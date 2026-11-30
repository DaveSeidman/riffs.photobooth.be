import fs from "node:fs/promises";
import sharp from "sharp";
import path from "node:path";

export function normalizePortraitContext({ peopleCount = 1, affinities = [], treatment } = {}) {
  if (!Number.isInteger(peopleCount) || peopleCount < 1 || peopleCount > 4)
    throw Object.assign(new Error("Choose between one and four guests."), { status: 400 });
  if (!Array.isArray(affinities) || (affinities.length && affinities.length !== peopleCount) ||
      affinities.some(a => !["pulse", "blush"].includes(a)))
    throw Object.assign(new Error("Invalid guest colour selections."), { status: 400 });
  if (treatment !== undefined && !["pulse", "blush"].includes(treatment))
    throw Object.assign(new Error("Choose Blush or Pulse."), { status: 400 });
  return { peopleCount, affinities, treatment };
}

export function dramaticPoseSpec(context) {
  const { peopleCount, affinities, treatment } = normalizePortraitContext(context);
  const blush = treatment === "blush";
  const spec = {
    id: `riiffs-${treatment || "pulse"}-portrait-v18`,
    label: `Lunar ${blush ? "Blush" : "Pulse"}`,
    aspectRatio: "2:3",
    prompt: `Photographically restyle IMAGE 1 as a RiiFFS Lunar fragrance campaign portrait. Keep its actual people and original faces; edit the photograph instead of casting or generating new people. Format: vertical 2:3, composed for a 4 by 6 inch postcard.

IDENTITY LOCK: This is a photographic restyling of the actual people in IMAGE 1, not a recasting or a face redesign. Each guest must look unmistakably like the same individual in their source photo. Preserve their underlying facial anatomy and proportions: face shape, forehead, hairline, eye shape and spacing, eyelids, eyebrows, nose bridge and tip, natural lip shape, cheekbones, jawline, chin, ears, facial asymmetry and distinguishing marks. Preserve apparent age, natural complexion, skin texture, hair, facial hair and glasses. Do not beautify, idealize, slim, widen, symmetrize, age or de-age faces; do not substitute a generic fragrance-model face or blend features between guests. Change the photography, lighting, colour grading and expression, never the person's identity or permanent facial features. Coloured light may illuminate skin without changing the person's underlying skin tone.

NO CELEBRITY OR MODEL SUBSTITUTION: Never replace a guest with a celebrity, actor, public figure, professional model or lookalike. Do not import familiar faces from fragrance advertising, cinema or your training examples, even if they share a guest's complexion, hairstyle, age or facial hair. The source faces are locked photographic material: retain their individual landmarks, proportions and fine details instead of synthesizing more glamorous alternatives. Borrow only photographic treatment from the campaign genre. Retain the source head angle and permanent facial landmarks while directing the serious expression below. Do not use a generic model face to achieve it.

EXPRESSION VERSUS ANATOMY: Expressions may move facial muscles naturally, but must not remodel the face. Gently closed lips must retain that guest's own lip shape; a serious gaze must retain their actual eyes, brows and eye spacing. Keep head angles close to the source and use only subtle head turns. If a dramatic pose, expression or campaign treatment would weaken likeness, simplify it and preserve the original face instead. Recognizability takes priority over glamour, pose and styling. Before returning the image, compare every face against IMAGE 1 and correct any identity drift.

CAST SELECTION: Include a guest only when more than half of their face is visible in IMAGE 1, including a recognizable side profile or a small background face. Include ALL of them exactly once. For each included guest, keep their left-to-right order and use only their own source face. CROPPED GUESTS: For an included guest with more than half of their face visible, naturally complete any cropped shoulders, clothed torso, body and missing facial edge so they look like a complete person within the final composition. Reconstruct only the missing portion of that same guest, guided by their visible anatomy, head angle, skin tone and clothing. Keep their visible facial features unchanged and do not cut off a guest at an internal edge of the composition. Omit incidental shoulders, limbs, backs of heads and people with half or less of their face visible. Never complete a cropped body by inventing a face for a person who does not meet this visibility rule. Never add an extra person, duplicate a guest or borrow features from a clearer face elsewhere in the group.

REFERENCE ROLES: IMAGE 1 is the ONLY source of human identities. The booth estimates ${peopleCount} guests, but the face visibility rule in CAST SELECTION overrides the estimate. Preserve every included person's distinctive identity and clothing requirements. Ignore screen effects, preview products and the booth background in the source.

EXPRESSION DIRECTION, SUBJECT TO THE IDENTITY LOCK: EVERY included guest must have a serious, composed, confident perfume-campaign expression, even if they are smiling in IMAGE 1. Gently close their lips, relax the jaw and remove the smile while keeping their own natural lip shape, facial anatomy and identity. No smiling, grinning, laughter, visible teeth, playful expressions, exaggerated pouting or open mouths on any guest. Use a calm, focused direct or sidelong gaze, neither sad nor angry. Keep the source head angle; create the editorial mood through stillness, tailored posture, lighting and colour rather than a sensual expression or a different face. Check every guest individually before returning the image.

STAGING: ${peopleCount === 1 ? "For an actual solo guest: One close portrait retaining the source head angle and facial proportions. Face on the right half, extending from the top edge to about two-thirds of the image height, with only the top of the hair slightly cropped. Shoulders occupy the lower third on the right. If CAST SELECTION identifies additional eligible guests, use the group staging below instead. GROUP STAGING: Keep all eligible guests in compact staggered rows toward the right, with full separate faces inside the frame and 3 percent clearance at the right edge; reconstruct cropped shoulders and clothed bodies behind the table." : `Keep all eligible guests recognizable, arranged together toward the right with clear separate faces. The numerical booth estimate is not a cast limit; never remove a visible eligible guest to match that number. Arrange groups in staggered rows within the portrait frame, retain every included face and preserve their original left-to-right order. Pull the camera back enough to complete the cropped guests instead of pressing anyone against the right edge. Fit every full face, both ears and the reconstructed missing facial edge inside the frame, leaving at least 3 percent clear space at the right image edge. Reconstruct visible shoulders naturally; let clothed bodies continue behind the tabletop.`} COMPOSITION MARGINS: Every included face, including the hair, ears and chin, must fit completely to the RIGHT of 48 percent of the image width. For groups, arrange compact staggered rows on the right without shrinking faces excessively or dropping anyone. The left side contains only the same continuous photographic background and the empty tabletop. The booth places a fixed title block at x=4.5–41.5 percent, y=6–19 percent, and a fixed product at x=5.5–34.5 percent, y=63–95 percent. These areas must be clear of faces, heads and hair. Do not place any guest's facial features behind these areas. These are placement coordinates only; do not draw boxes, text, dividing lines or graphic panels. Keep the photography continuous across the whole frame. Photograph a single coherent scene through one camera lens. Background clouds and lighting extend continuously across the whole frame. No graphic design, layout, columns, panels, rectangles, divisions, strips or borders. Elegant, fully clothed evening tailoring, respecting cultural or religious garments and age-appropriate styling. Never infer gender, relationships or scent preference from appearance.

WARDROBE AND CONTENT: Create a fully clothed, nonsexual luxury fragrance advertisement. Every guest wears opaque, elegant tailored clothing covering the chest and torso. No nudity, partial nudity, see-through clothing, lingerie, underwear styling, exposed cleavage, fetishwear, sexual or suggestive poses, intimate touching, erotic framing or suggestive imagery. Faces and hands may remain naturally visible. Preserve cultural and religious clothing and use strictly age-appropriate, nonsexual styling for every guest, especially anyone who appears young. Convey the Blush or Pulse brand through the existing colour palette, atmospheric light, clouds and refined tailoring, never through sexualization. These restrictions apply even if the source wardrobe or pose is revealing.

PHOTOGRAPHY: ${blush ? "Luminous white and powder-pink clouds, soft rose light, airy pearl highlights and a natural warm complexion." : "Deep black-plum atmosphere, cobalt and violet light, restrained raspberry edges and a natural warm complexion."} A single continuous ${blush ? "WHITE satin-gloss table with a soft rose light spill and a subtle low-contrast sheen" : "dark polished table with restrained cobalt reflections"} fills the bottom 14 percent of the frame, extending across its full width. Its straight rear edge is near 86 percent of the image height. Show a real horizontal tabletop in front of the guests, with enough visible surface for a small product to stand near the bottom left. Keep this surface empty. The tabletop continues beyond the bottom and both side edges of the image; do not show its front edge, vertical fascia or legs. The table must stay below every face. Premium editorial photography with recognizable faces, natural skin texture and a softly out-of-focus background. Return a clean photograph with empty hands and no products, perfume bottles, text, logos, slogans, watermark or ad layout anywhere. All campaign artwork is added after this photograph is returned.`,
  };
  return spec;
}

export async function createPostcardAsset(buffer, directory, photoId, context) {
  const { peopleCount, treatment = "pulse" } = normalizePortraitContext(context);
  const width = 1200;
  const height = 1800;
  await sharp(buffer).rotate().resize(width,height,{fit:"cover",position:"centre"})
    .withMetadata({density:300}).jpeg({quality:96,chromaSubsampling:"4:4:4"})
    .toFile(path.join(directory,`${photoId}-artwork.jpg`));
  await fs.copyFile(path.join(directory,`${photoId}-artwork.jpg`),path.join(directory,`${photoId}-postcard.jpg`));
  return {postcard:`/photos/${photoId}-postcard.jpg`,artwork:`/photos/${photoId}-artwork.jpg`,compositionVersion:3,compositionPending:true,printSize:"4x6",printDpi:300};
}
