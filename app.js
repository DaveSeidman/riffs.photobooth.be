import { createReviewStore, mountReviews } from "./utils/reviews.js";
import { falInput } from "./utils/falUtils.js";
import { photoShareUrl, takeawayShareUrl } from "./utils/photoShareUrl.js";
import { dramaticPoseSpec, createPostcardAsset } from "./utils/lunarExperience.js";
import { createAnalyticsStore } from "./utils/analytics.js";
import sharp from "sharp";
import { createGenerationFallback } from "./utils/generationFallback.js";
import { createStripPipeline } from "./utils/stripPipeline.js";
import { createPostcardPrinter } from "./utils/postcardPrinter.js";
import { logEvent } from "./utils/logger.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import fs from "node:fs";
import express from "express";
import cors from "cors";
import multer from "multer";
import { config, publicConfig } from "./config.js";
import { ensureDirectories, createUploadMiddleware } from "./utils/fileUtils.js";
import { createFalEditor } from "./utils/falUtils.js";
import { resizeForModel, fetchBuffer, saveSourceImage } from "./utils/imageUtils.js";
import { normalizeMode, publicLunarStyles, publicRiiffsStyles, publicModes, styleTransferSpec } from "./modes.js";
import { createActivityStore } from "./utils/activity.js";

export function createApp(overrides = {}) {
  const runtimeConfig = overrides.config || config;
  const editor = overrides.editor || createFalEditor({
    credentials: runtimeConfig.falKey,
    model: runtimeConfig.falModel,
    resolution: runtimeConfig.falResolution,
    thinkingLevel: runtimeConfig.falThinkingLevel,
    timeoutMs: Math.max(runtimeConfig.falTimeoutMs, runtimeConfig.campaignTimeoutMs || 120000, (runtimeConfig.fallback?.normalDurationMs || 17000) * 2 + 5000),
  });
  const app = express();

  ensureDirectories([runtimeConfig.directories.uploads, runtimeConfig.directories.photos]);
  const reviews = createReviewStore(runtimeConfig.directories.photos);
  const analytics = createAnalyticsStore(runtimeConfig.directories.photos);
  const generation = createGenerationFallback({ directory: runtimeConfig.directories.photos, settings: runtimeConfig.fallback });
  const activity = createActivityStore(runtimeConfig.directories.photos, { timezone: runtimeConfig.statusTimezone });
  const strips = createStripPipeline({ directory: runtimeConfig.directories.photos, editor, generation, settings: runtimeConfig.print, uploadPrint: overrides.uploadPrint });
  app.locals.strips = strips;
  const postcards=createPostcardPrinter({directory:runtimeConfig.directories.photos,settings:runtimeConfig.print,uploadPrint:overrides.uploadPrint,fetchStatus:overrides.fetchPrintStatus});
  app.locals.postcards=postcards;
  const pathForPhoto = (id) => path.join(runtimeConfig.directories.photos, `${id}.jpg`);
  const startedAt = Date.now();
  const statusPage = (_request, response) => response.type("html").send(fs.readFileSync(new URL("./utils/status-page.html", import.meta.url), "utf8"));
  const upload = createUploadMiddleware(runtimeConfig.directories.uploads, runtimeConfig.uploadMaxBytes);

  app.use((request, response, next) => {
    const requestId = crypto.randomUUID();
    request.requestId = requestId;
    response.setHeader("X-Request-Id", requestId);
    const started = performance.now();
    const details = { requestId, method: request.method, path: request.path };
    logEvent("http.started", { ...details, contentType: request.get("content-type"), contentLength: request.get("content-length") });
    response.on("finish", () => logEvent("http.completed", { ...details, status: response.statusCode, durationMs: Math.round(performance.now() - started) }));
    response.on("close", () => {
      if (!response.writableFinished) logEvent("http.disconnected", { ...details, durationMs: Math.round(performance.now() - started) }, "warn");
    });
    next();
  });
  app.use(cors({
    exposedHeaders: ["X-Request-Id"],
    origin(origin, callback) {
      if (!origin || runtimeConfig.allowedOrigins.length === 0 || runtimeConfig.allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(Object.assign(new Error("This frontend origin is not allowed."), { status: 403 }));
    },
  }));
  app.use(express.json());
  mountReviews(app,reviews,runtimeConfig.reviewToken,runtimeConfig.publicPhotoOrigin,runtimeConfig.publicTakeawayUrl);
  app.use("/uploads", express.static(runtimeConfig.directories.uploads));
  app.use("/photos", express.static(runtimeConfig.directories.photos));

  app.get("/", (request, response) => request.get("accept")?.includes("text/html") ? statusPage(request, response) : response.json({
    status: "ok",
    service: "lunar-photobooth-backend",
    aiConfigured: Boolean(runtimeConfig.falKey),
  }));
  app.get("/status", statusPage);
  app.get("/api/status", async (_request, response) => {
    await Promise.all([strips.refreshPrintStatuses(),postcards.refresh()]);
    const snapshot = activity.snapshot(Number(_request.query.activityPage ?? 1), Number(_request.query.activityPageSize));
    response.set("Cache-Control", "no-store").json({
    ...snapshot,
    recent: snapshot.recent.map(job => {
      const review = reviews.get(job.id);
      const status = review?.status === "composition_failed" ? "composition_failed"
        : review?.compositionPending && job.status === "completed" ? "composing" : job.status;
      return {...job, status, printStatus:postcards.get(job.id)?.status};
    }),
    analytics: analytics.snapshot(),
    status: "ok",
    aiConfigured: Boolean(runtimeConfig.falKey),
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    generation: generation.policy(),
    strips: strips.snapshot(),
    printer: postcards.snapshot(Number(_request.query.printPage ?? 1), Number(_request.query.printPageSize)),
    });
  });
  app.post("/api/status/completed/reset", (request, response) => {
    if (!request.is("application/json") || request.body?.reset !== true) return response.status(400).json({ message: "Send { reset: true } as JSON to reset the completed total." });
    const previous = activity.snapshot().completed.total;
    const snapshot = activity.resetCompletedTotal();
    logEvent("activity.completed-reset", { previous, total: snapshot.completed.total, resetAt: snapshot.completedResetAt });
    response.set("Cache-Control", "no-store").json(snapshot);
  });
  app.post("/api/analytics", express.text({ type: "text/plain", limit: "16kb" }), (request, response) => {
    let events;
    try { events = typeof request.body === "string" ? JSON.parse(request.body).events : request.body?.events; }
    catch { return response.status(400).json({ message: "Invalid analytics events." }); }
    if (!analytics.record(events, id => Boolean(reviews.get(id)) || takeawayAsset(id).status === 200)) return response.status(400).json({ message: "Invalid analytics events." });
    response.status(204).end();
  });
  app.get("/health", (_request, response) => response.json({ status: "ok" }));
  app.get("/config", (_request, response) => response.json({
    ...publicConfig(runtimeConfig),
    generation: generation.policy(),
    modes: publicModes(),
    lunarStyles: publicLunarStyles(),
    riiffsStyles: publicRiiffsStyles(),
  }));
  app.get("/modes", (_request, response) => response.json({ modes: publicModes() }));

  app.get("/api/reviews/analytics/history/:day", (req, res) => {
    const filename = analytics.historyPath(req.params.day);
    if (!filename) return res.sendStatus(404);
    res.download(filename, `booth-events-${req.params.day}.jsonl`, {dotfiles:"allow"});
  });
  app.get("/api/reviews/analytics/takeaway", (_req, res) => res.json(analytics.portraitActivity()));

  const validPhotoId = (request, response, next) => {
    if (!/^\d{13}-[a-f0-9]{6}$/.test(request.params.photoId)) return response.status(400).json({ message: "Invalid photo ID." });
    next();
  };
  const takeawayDirectory = fileURLToPath(new URL("./takeaway/", import.meta.url));
  app.get("/api/print-queue/:photoId/thumbnail/:kind", validPhotoId, async (req, res, next) => {
    const { photoId, kind } = req.params;
    const proof = postcards.proofPath(photoId);
    if (!proof || !["source", "composition"].includes(kind)) return res.sendStatus(404);
    const filename = kind === "source"
      ? path.join(runtimeConfig.directories.photos, `${photoId}-source.jpg`)
      : fs.existsSync(proof) ? proof : path.join(runtimeConfig.directories.photos, `${photoId}-postcard.jpg`);
    if (!fs.existsSync(filename)) return res.sendStatus(404);
    try {
      const thumbnail = await sharp(filename).rotate().resize({
        width: 160, height: 220, fit: "inside", withoutEnlargement: true,
      }).jpeg({ quality: 80 }).toBuffer();
      res.set("Cache-Control", "private, max-age=300").type("jpeg").send(thumbnail);
    } catch (error) { next(error); }
  });
  const takeawayPage = fs.readFileSync(new URL("./utils/takeaway.html", import.meta.url),"utf8");
  app.use("/takeaway-assets", express.static(takeawayDirectory));
  const takeawayAsset=id=>{
    const record=reviews.get(id);
    if(record?.compositionPending)return {status:503,code:"portrait_pending",message:"Your portrait is finishing. Please try again in a moment."};
    if(record?.status==="composition_failed")return {status:503,code:"portrait_failed",message:"This portrait could not be finished. Please take another photo at the booth."};
    const postcard=`${id}-postcard.jpg`;
    const filename=fs.existsSync(path.join(runtimeConfig.directories.photos,postcard))?postcard:`${id}.jpg`;
    if(!fs.existsSync(path.join(runtimeConfig.directories.photos,filename)))return {status:404,message:"This portrait is unavailable. Scan the QR code on the booth again."};
    return {status:200,photo:`/photos/${filename}`,filename:`Riiffs-Lunar-${id}.jpg`};
  };
  app.get("/api/takeaways/:photoId",validPhotoId,(req,res)=>{
    res.set("Cache-Control","no-store");
    const {status,...result}=takeawayAsset(req.params.photoId);
    if(result.code==="portrait_pending")res.set("Retry-After","3");
    res.status(status).json(result);
  });
  app.get("/takeaway/:photoId", validPhotoId, (req,res) => {
    const id = req.params.photoId;
    if(runtimeConfig.publicTakeawayUrl){
      res.set("Cache-Control","no-store");
      return res.redirect(302,takeawayShareUrl(req,id,runtimeConfig.publicPhotoOrigin,runtimeConfig.publicTakeawayUrl));
    }
    const asset=takeawayAsset(id);
    if(asset.status!==200)return res.status(asset.status).type("text").send(
      asset.code==="portrait_pending" ? "Check back in a moment for your portrait." : "Scan the QR code on the booth to open your portrait."
    );
    res.type("html").send(takeawayPage.replaceAll("__ASSET__",asset.photo).replace("__FILENAME__",asset.filename).replace("__PHOTO_ID__",id));
  });
  app.get("/photos/:photoId/strip", validPhotoId, async (request, response) => {
    await strips.refreshPrintStatuses();
    const job = strips.get(request.params.photoId);
    if (!job) return response.status(404).json({ message: "No strip preparation job for this portrait." });
    response.set("Cache-Control", "no-store").json(job);
  });
  app.post("/photos/:photoId/strip/rebuild", validPhotoId, async (request, response, next) => {
    try { await strips.rebuild(request.params.photoId); response.json(strips.get(request.params.photoId)); } catch (error) { next(error); }
  });

  const progress = new Map();
  app.get("/api/generation-progress/:id", (req, res) => {
    res.set("Cache-Control", "no-store").json({ stage: progress.get(req.params.id) ?? null });
  });

  const compositionTokens = new Map();
  app.post("/api/compositions/:photoId", (req,res,next) => {
    const ticket = compositionTokens.get(req.params.photoId);
    if (!ticket || ticket.expires < Date.now() || req.get("authorization") !== `Bearer ${ticket.token}`)
      return res.status(401).json({message:"Composition access expired. Please generate again."});
    next();
  }, upload.single("photo"), async (req,res,next) => {
    try {
      if (!req.file && typeof req.body.failure === "string") {
        reviews.finish(req.params.photoId,"composition_failed",{compositionPending:false,compositionError:req.body.failure.slice(0,500)});
        return res.json({success:true});
      }
      if (!req.file) return res.status(400).json({message:"Rendered image is required."});
      const metadata = await sharp(req.file.path).metadata();
      if (metadata.width !== 1200 || metadata.height !== 1800)
        return res.status(400).json({message:"Rendered image must be 1200 × 1800."});
      const target = path.join(runtimeConfig.directories.photos,`${req.params.photoId}-postcard.jpg`);
      const temporary = target + `.${crypto.randomUUID()}.rendering`;
      await sharp(req.file.path).withMetadata({density:300}).jpeg({quality:96,chromaSubsampling:"4:4:4"}).toFile(temporary);
      await fs.promises.rename(temporary,target);
      let compositionLayout;
      if (req.body.layout) {
        const candidate=JSON.parse(req.body.layout);
        const rect = r => r && ["x","y","width","height"].every(k=>Number.isFinite(r[k])&&r[k]>=0&&r[k]<=1);
        if (rect(candidate.title) && rect(candidate.bottle) && Array.isArray(candidate.faces) && candidate.faces.length<=12 && candidate.faces.every(rect))
          compositionLayout=candidate;
      }
      reviews.finish(req.params.photoId,"completed",{compositionPending:false,compositionVersion:3,bottleRenderer:"threejs",compositionLayout});
      let printStatus='disabled';
      try{printStatus=postcards.enqueue(req.params.photoId,target).status;}
      catch(error){printStatus='print-failed';logEvent('postcard.print-failed',{photoId:req.params.photoId,error:error.message},'error');}
      res.json({success:true,printStatus});
    } catch (error) { next(error); }
    finally { if (req.file) await fs.promises.unlink(req.file.path).catch(()=>{}); }
  });

  app.post("/submit", upload.single("photo"), async (request, response, next) => {
    let activePhotoId;
    const progressId = request.body?.progressId;
    const track = /^[a-f0-9-]{36}$/i.test(progressId ?? "") && !progress.has(progressId);
    const setStage = stage => { if (track) progress.set(progressId, stage); };
    const onQueueUpdate = ({status}) => {
      if (status === "IN_QUEUE") setStage("queued");
      if (status === "IN_PROGRESS") setStage("generating");
      if (status === "COMPLETED") setStage("finishing");
    };
    try {
      if (!request.file) {
        response.status(400).json({ success: false, message: "A photo file is required." });
        return;
      }
      if (!runtimeConfig.falKey && !overrides.editor && runtimeConfig.fallback?.enabled === false) {
        response.status(503).json({ success: false, message: "The image service is not configured." });
        return;
      }

      const photoId = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
      const mode = normalizeMode(request.body.mode);
      const isCampaign = request.body.style === 'dramatic-pose';
      let portraitContext;
      if (isCampaign) {
        try { portraitContext = JSON.parse(request.body.portraitContext || '{}'); }
        catch { return response.status(400).json({success:false,message:'Invalid portrait context.'}); }
      }
      const style = isCampaign ? dramaticPoseSpec(portraitContext) : styleTransferSpec({ mode, styleId: request.body.style });
      const promptOverride = typeof request.body.promptOverride === "string"
        ? request.body.promptOverride.trim()
        : "";
      if (promptOverride.length > 20_000) {
        response.status(400).json({ success: false, message: "Prompt override is too long." });
        return;
      }
      logEvent("generation.started", { requestId: request.requestId, photoId, mode, style: style.id, customPrompt: Boolean(promptOverride), uploadBytes: request.file.size });
      activity.start(photoId, style.label);
      activePhotoId = photoId;
      setStage("preparing");
      const inputWidth = isCampaign ? Math.max(1024, runtimeConfig.falInputWidth || 512) : runtimeConfig.falInputWidth || 512;
      const thinkingLevel = isCampaign ? runtimeConfig.campaignThinkingLevel ?? "minimal" : runtimeConfig.falThinkingLevel;
      const originalBuffer = await fs.promises.readFile(request.file.path);
      const modelBuffer = await resizeForModel(originalBuffer, inputWidth);
      logEvent("generation.source-prepared", { requestId: request.requestId, photoId, bytes: modelBuffer.length, inputWidth });
      const inferenceStarted = performance.now();
      const deadlineMs = generation.policy().fallbackAfterMs;
      const failureSimulation = ["offline", "error", "timeout"].includes(request.body.failureSimulation) ? request.body.failureSimulation : "none";
      if (failureSimulation !== "none") logEvent("generation.simulation", { photoId, failureSimulation }, "warn");
      const aiAvailable = Boolean(runtimeConfig.falKey || overrides.editor);
      const prepareStrip = !isCampaign && mode === "lunar" && runtimeConfig.print?.prepareStrips;
      const canUpload = failureSimulation === "none" && aiAvailable && editor.upload && editor.edit;
      // A strip reuses the primary upload for its second edit.
      const sourceUrlPromise = prepareStrip && canUpload
        ? Promise.resolve().then(() => editor.upload(modelBuffer, request.file.filename))
        : null;
      const primaryReady = (async () => {
        const runner = isCampaign ? { run: async ({ aiTask }) => {
          const signal = AbortSignal.timeout(runtimeConfig.campaignTimeoutMs || 120000);
          try {
            return { ...await aiTask(signal), generationMode: "ai" };
          } catch (error) {
            const fallbackReason = signal.aborted ? "timeout" : "error";
            logEvent("generation.campaign-fallback", {
              requestId: request.requestId, photoId, fallbackReason,
              status: error.status, message: error.message,
            }, "warn");
            setStage("finishing");
            return {
              buffer: await sharp(originalBuffer).rotate().jpeg({ quality: 94 }).toBuffer(),
              generationMode: "local", fallbackReason,
            };
          }
        } } : generation;
        const generated = await runner.run({ photoId, role: "selected", styleId: style.id, sourceBuffer: originalBuffer, startedAt: inferenceStarted, deadlineMs, failureSimulation,
          aiTask: async (signal) => {
            if (!aiAvailable) throw new Error("AI service is not configured.");
            const prompt=promptOverride || style.prompt;
            const aspectRatio = isCampaign ? style.aspectRatio : undefined;
            const {image_urls,...parameters}=falInput({model:runtimeConfig.falModel,resolution:runtimeConfig.falResolution,thinkingLevel,imageUrl:[],prompt,aspectRatio});
            const editContext = { signal, onQueueUpdate, thinkingLevel, aspectRatio };
            reviews.start({id:photoId,prompt,model:runtimeConfig.falModel,parameters,styleId:style.id,styleLabel:style.label,portraitContext:portraitContext||null},modelBuffer,null);
            let output;
            if (canUpload) {
              const uploadSource = sourceUrlPromise ?? editor.upload(modelBuffer, request.file.filename);
              const sourceUrl = isCampaign ? [await uploadSource] : await uploadSource;
              signal.throwIfAborted();
              output = { styledUrl: await editor.edit(sourceUrl, prompt, { ...editContext, photoId, role: "selected" }) };
            } else output = await editor.styleTransfer(modelBuffer, request.file.filename, prompt, editContext);
            setStage("finishing");
            const image = await fetchBuffer(output.styledUrl, signal);
            return { ...output, buffer: await sharp(image).rotate().jpeg({ quality: 94, chromaSubsampling: "4:4:4" }).toBuffer(), label: promptOverride ? "Custom portrait" : style.label, styleProfile: style.id };
          },
        });
        logEvent("generation.portrait-ready", { requestId: request.requestId, photoId, generationMode: generated.generationMode, durationMs: Math.round(performance.now() - inferenceStarted) });
        const [postcardAssets] = await Promise.all([
          isCampaign && createPostcardAsset(generated.buffer, runtimeConfig.directories.photos, photoId, portraitContext),
          fs.promises.writeFile(pathForPhoto(photoId), generated.buffer),
          saveSourceImage({ sourceBuffer: originalBuffer, outputDirectory: runtimeConfig.directories.photos, photoId }),
        ]);
        if (postcardAssets) generated.postcardAssets = postcardAssets;
        return generated;
      })();
      if (prepareStrip) {
        try {
          strips.start({ photoId, selectedStyle: { ...style, label: promptOverride ? "Custom portrait" : style.label }, sourceBuffer: modelBuffer, sourceFilename: request.file.filename, originalBuffer, sourceUrlPromise, primaryReady, startedAt: inferenceStarted, deadlineMs, aiAvailable, failureSimulation });
        } catch (error) { logEvent("strip.start-failed", { photoId, message: error.message }, "error"); }
      }
      const generated = await primaryReady;
      const styledUrl = generated.styledUrl || `/photos/${photoId}.jpg`;
      logEvent("generation.saved", { requestId: request.requestId, photoId });
      activity.finish(photoId, "completed", { generationMode: generated.generationMode, style: generated.label || style.label });
      reviews.finish(photoId,"completed",{generationMode:generated.generationMode,durationMs:Math.round(performance.now()-inferenceStarted),compositionPending:generated.postcardAssets?.compositionPending,compositionVersion:generated.postcardAssets?.compositionVersion});
      activePhotoId = null;
      let compositionToken;
      if (isCampaign) {
        for (const [id,ticket] of compositionTokens) if (ticket.expires < Date.now()) compositionTokens.delete(id);
        compositionToken = crypto.randomUUID();
        compositionTokens.set(photoId,{token:compositionToken,expires:Date.now()+10*60*1000});
      }
      response.json({
        success: true,
        input: `/uploads/${request.file.filename}`,
        output: {
          styled: styledUrl,
          // Temporary aliases keep older deployed frontends compatible.
          variantA: styledUrl,
          variantB: styledUrl,
          past: styledUrl,
          future: styledUrl,
          photoId,
          compositionToken,
          photo: `/photos/${photoId}.jpg`,
          shareUrl: isCampaign ? takeawayShareUrl(request,photoId,runtimeConfig.publicPhotoOrigin,runtimeConfig.publicTakeawayUrl)
            : photoShareUrl(request,`/photos/${photoId}.jpg`,runtimeConfig.publicPhotoOrigin),
          sourcePhoto: `/photos/${photoId}-source.jpg`,
          animation: null,
          printStatus: prepareStrip ? "preparing-strip" : isCampaign&&postcards.enabled ? "awaiting-composition" : "disabled",
          stripStatusUrl: prepareStrip ? `/photos/${photoId}/strip` : null,
          mode,
          styleProfile: generated.styleProfile || style.id,
          styleLabel: generated.label || style.label,
          generationMode: generated.generationMode,
          fallbackReason: generated.fallbackReason,
          ...(generated.postcardAssets || {}),
        },
      });
    } catch (error) {
      logEvent("generation.failed", { requestId: request.requestId, photoId: activePhotoId, error: { name: error.name, message: error.message } }, "error");
      if (activePhotoId) { activity.finish(activePhotoId, "failed"); reviews.finish(activePhotoId,"failed"); }
      next(error);
    } finally {
      if (track) progress.delete(progressId);
    }
  });

  app.use((error, _request, response, _next) => {
    if (error instanceof multer.MulterError) {
      response.status(400).json({ success: false, message: error.message });
      return;
    }
    console.error("Request failed:", error);
    response.status(error.status || 500).json({ success: false, message: error.message || "Unexpected server error." });
  });

  return app;
}
