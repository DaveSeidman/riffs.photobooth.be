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
  const { peopleCount, treatment } = normalizePortraitContext(context);
  const blush = treatment === "blush";
  const spec = {
    id: `riiffs-${treatment || "pulse"}-portrait-v26`,
    label: `Lunar ${blush ? "Blush" : "Pulse"}`,
    aspectRatio: "2:3",
    prompt: `Photograph the real people from IMAGE 1 as a premium Lunar ${blush ? "Blush" : "Pulse"} fragrance campaign. Use a vertical 2:3 format. Return a clean photograph for later compositing, with an empty tabletop and no perfume bottles, props, product shadows, text, graphics, logos or watermark.

Keep every guest recognizable and distinct. Preserve characteristic facial proportions, apparent age, complexion, eyewear and facial hair. Use gentle light on faces. Style them with relaxed, serious expressions and elegant opaque clothing that covers the chest and torso. Make the treatment fully clothed, nonsexual and age-appropriate. Keep cultural and religious clothing.

The booth estimates ${peopleCount} guests. Include each foreground guest with more than half their face visible exactly once, in their original left-to-right order. Ignore incidental people behind the posing group, even when their faces are visible. A person clearly farther from the camera whose body would occupy less than half the final frame width is likely a background bystander. Keep foreground guests posing in the group even when each occupies less than half the width. Include recognizable profiles of foreground guests. Complete cropped shoulders, clothed bodies and missing facial edges where needed. Leave out incidental limbs and less-visible people. Avoid adding, merging or duplicating faces.

Put the guests on the right, with every face right of center and the highest hairline at least 30% from the top. For groups, use compact staggered rows and leave breathing room at the right edge. Keep the left half and the upper 30% clear for branding. Let ${blush ? "powder-pink clouds, warm rose and pearl highlights" : "black-plum atmosphere, cobalt and violet light with raspberry edges"} extend continuously across the frame. Across the bottom 14%, place a full-width ${blush ? "white satin-gloss with soft rose spill" : "dark polished with restrained cobalt reflections"} tabletop with a perfectly horizontal rear edge. Keep the table empty and the camera level.`,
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
