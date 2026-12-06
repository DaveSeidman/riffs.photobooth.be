import fs from 'node:fs';
import path from 'node:path';

export const ANALYTICS_EVENTS = new Set(['booth_view','booth_start','photo_captured','photo_retake','photo_approved','generation_start','generation_complete','generation_error','takeaway_view','portrait_loaded','share_start','share_complete','download_started','link_copied','share_cancelled','share_error']);
const portraitEvents = {
  takeaway_view: 'views',
  portrait_loaded: 'loads',
  download_started: 'downloads',
  share_complete: 'shares',
  link_copied: 'linkCopies',
};

export function createAnalyticsStore(directory) {
  const file = path.join(directory, '.analytics.json');
  const history = path.join(directory, '.analytics-history');
  let state = { since: new Date().toISOString(), counts: { live: {}, test: {} }, recent: [], seen: [] };
  if (fs.existsSync(file)) state = JSON.parse(fs.readFileSync(file, 'utf8'));
  state.portraits ??= { live: {}, test: {} };
  return {
    record(events, validPortrait = () => true) {
      if (!Array.isArray(events) || events.length > 30 || events.some(event => !event || !ANALYTICS_EVENTS.has(event.name) || typeof event.id !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(event.id) || !['live','test'].includes(event.environment) || !['booth','takeaway'].includes(event.site))) return false;
      const next = structuredClone(state);
      const seen = new Set(next.seen);
      const archived = [];
      const receivedAt = new Date().toISOString();
      for (const event of events) {
        if (seen.has(event.id)) continue;
        seen.add(event.id);
        const clean = { name: event.name, site: event.site, environment: event.environment, at: receivedAt };
        if (['lunar-pulse','lunar-blush','custom'].includes(event.style)) clean.style = event.style;
        if (['ai','local'].includes(event.mode)) clean.mode = event.mode;
        if (Number.isFinite(event.durationMs)) clean.durationMs = Math.min(600000, Math.max(0, Math.round(event.durationMs)));
        const counts = next.counts[event.environment];
        counts[event.name] = (counts[event.name] || 0) + 1;
        if (event.name === 'generation_complete' && clean.mode) {
          const outcome = `generation_complete_${clean.mode}`;
          counts[outcome] = (counts[outcome] || 0) + 1;
        }
        const field = portraitEvents[event.name];
        if (field && event.site === 'takeaway' && typeof event.photoId === 'string' && /^\d{13}-[a-f0-9]{6}$/.test(event.photoId) && validPortrait(event.photoId)) {
          const portraits = next.portraits[event.environment];
          const portrait = portraits[event.photoId] ??= {};
          portrait[field] ??= clean.at;
          archived.push({...clean, id:event.id, photoId:event.photoId});
        } else archived.push({...clean, id:event.id});
        next.recent.unshift(clean);
      }
      if (seen.size === state.seen.length) return true;
      next.recent = next.recent.slice(0, 40);
      next.seen = [...seen].slice(-10000);
      fs.mkdirSync(history, {recursive:true});
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(next));
      fs.appendFileSync(path.join(history,`${receivedAt.slice(0,10)}.jsonl`), archived.map(row=>JSON.stringify(row)+'\n').join(''));
      fs.renameSync(`${file}.tmp`, file);
      state = next;
      return true;
    },
    snapshot() {
      const unique = Object.fromEntries(Object.entries(state.portraits).map(([environment, portraits]) => {
        const rows = Object.values(portraits);
        return [environment, Object.fromEntries(Object.values(portraitEvents).map(field => [field, rows.filter(row => row[field]).length]))];
      }));
      return { since: state.since, counts: state.counts, recent: state.recent, unique };
    },
    historyPath(day) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
      const filename = path.join(history, `${day}.jsonl`);
      return fs.existsSync(filename) ? filename : null;
    },
    portraitActivity() { return state.portraits; },
  };
}
