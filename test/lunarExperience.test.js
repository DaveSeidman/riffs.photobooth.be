import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";
import request from "supertest";
import {
  dramaticPoseSpec,
  createPostcardAsset,
} from "../utils/lunarExperience.js";
import { createApp } from "../app.js";
import { config } from "../config.js";

const context = { peopleCount: 2, affinities: ["pulse", "blush"] };
const photo = await sharp({
  create: { width: 80, height: 80, channels: 3, background: "#ab7c9f" },
})
  .jpeg()
  .toBuffer();
test("campaign direction preserves identities, supports solo and groups, and never assigns scent by appearance", () => {
  const pair = dramaticPoseSpec(context);
  assert.equal(pair.aspectRatio, "2:3");
  assert.match(pair.prompt, /^HIGHEST PRIORITY — PRESERVE EACH GUEST’S LIKENESS/);
  assert.match(pair.prompt, /Never average faces/);
  assert.match(pair.prompt, /FINAL LIKENESS CHECK/);
  assert.match(pair.prompt, /Include ALL of them exactly once/);
  assert.match(pair.prompt, /face visibility rule in CAST SELECTION overrides the estimate/);
  assert.match(pair.prompt, /more than half of their face is visible/);
  assert.match(pair.prompt, /EVERY included guest must have a serious, composed, confident/);
  assert.match(pair.prompt, /no products, perfume bottles, text, logos/);
  assert.doesNotMatch(pair.prompt,/IMAGE 2|PRODUCT ACCURACY|Include BOTH/);
  assert.match(pair.prompt, /Never infer gender/);
  assert.match(dramaticPoseSpec({ peopleCount: 1 }).prompt, /One close portrait retaining the source head angle/);
  assert.match(dramaticPoseSpec({ peopleCount: 4 }).prompt, /all eligible guests/);
  assert.throws(() => dramaticPoseSpec({ peopleCount: 5 }));
  assert.throws(() => dramaticPoseSpec({ peopleCount: 2, affinities: ["pulse"] }));
});
test("both campaign prompts direct serious expressions, reconstruct eligible cropped guests and forbid suggestive content", () => {
  for (const treatment of ["blush", "pulse"]) {
    const {prompt} = dramaticPoseSpec({peopleCount: 3, treatment});
    assert.match(prompt, /even if they are smiling in IMAGE 1/);
    assert.match(prompt, /Gently close their lips/);
    assert.match(prompt, /No smiling, grinning, laughter, visible teeth/);
    assert.doesNotMatch(prompt, /keep the source expression|Preserve their expression|slightly parted/);
    assert.match(prompt, /complete any cropped shoulders, clothed torso, body and missing facial edge/);
    assert.match(prompt, /people with half or less of their face visible/);
    assert.match(prompt, /No nudity, partial nudity, see-through clothing/);
    assert.match(prompt, /sexual or suggestive poses/);
    assert.match(prompt, /opaque, elegant tailored clothing covering the chest and torso/);
    assert.match(prompt, /strictly age-appropriate, nonsexual styling/);
    assert.match(prompt, /brand through the existing colour palette, atmospheric light, clouds and refined tailoring/);
  }
});
test("Both fragrances stage every guest on the right with headroom and clear foreground", () => {
  const blush=dramaticPoseSpec({peopleCount:3,treatment:"blush"});
  const pulse=dramaticPoseSpec({peopleCount:3,treatment:"pulse"});
  for(const {prompt,id} of [blush,pulse]) {
    assert.match(id,/v24$/);
    assert.match(prompt,/entire cast on the RIGHT/);
    assert.match(prompt,/lower-left foreground/);
    assert.match(prompt,/highest hairline at least 30 percent down/);
    assert.match(prompt,/both endpoints are at exactly the same height/);
    assert.match(prompt,/ENTIRE tabletop is empty/);
    assert.match(prompt,/product-shaped reflections or shadows/);
    assert.match(prompt,/Open space does NOT mean blank white space/);
    assert.doesNotMatch(prompt,/fixed product at|x=4.5/);
  }
});
test("postcard has physical 4 by 6 proportions and 300 dpi metadata", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lunar-postcard-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const output = await createPostcardAsset(photo, dir, "test", context);
  const metadata = await sharp(path.join(dir, "test-postcard.jpg")).metadata();
  assert.equal(metadata.width, 1200);
  assert.equal(metadata.height, 1800);
  assert.equal(metadata.density, 300);
  assert.equal(output.printSize, "4x6");
});
test("group postcards stay portrait and retain full-height composition", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lunar-group-card-"));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const source = await sharp({create:{width:100,height:100,channels:3,background:"#000"}})
    .composite([{input:Buffer.from('<svg width="100" height="100"><path d="M0 0H100V10H0ZM0 90H100V100H0Z" fill="white"/></svg>')}]).png().toBuffer();
  await createPostcardAsset(source,dir,"group",{peopleCount:4});
  const {data,info} = await sharp(path.join(dir,"group-postcard.jpg")).raw().toBuffer({resolveWithObject:true});
  assert.equal(info.width,1200);
  assert.equal(info.height,1800);
  for (const y of [5,1795]) assert.ok(data[(y*info.width+1000)*info.channels]>220,"source edges remain visible");
  assert.equal(dramaticPoseSpec({peopleCount:4}).aspectRatio,"2:3");
});
async function appFor(t, editor) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lunar-campaign-api-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return createApp({
    config: {
      ...config,
      falKey: "",
      falInputWidth: 512,
      allowedOrigins: [],
      fallback: { enabled: true, normalDurationMs: 20 },
      print: { prepareStrips: true, autoSubmit: false },
      directories: {
        uploads: path.join(dir, "uploads"),
        photos: path.join(dir, "photos"),
      },
    },
    editor,
  });
}
test("campaign preserves source detail, sends identity and bottle references, and returns a postcard without strip generation", async (t) => {
  let calls = 0, uploads = 0, prompt, sourceWidth;
  const app = await appFor(t, {
    async upload(buffer) {
      const uploadNumber = ++uploads;
      if (uploadNumber === 1) sourceWidth = (await sharp(buffer).metadata()).width;
      return `https://test.invalid/ref-${uploadNumber}.jpg`;
    },
    async edit(images, p, context) {
      calls++; prompt = p;
      assert.deepEqual(images, ["https://test.invalid/ref-1.jpg"]);
      assert.equal(context.aspectRatio, '2:3');
      return `data:image/jpeg;base64,${photo.toString('base64')}`;
    },
  });
  const highResolutionSource = await sharp({create:{width:1600,height:1200,channels:3,background:"#ab7c9f"}}).jpeg().toBuffer();
  const response = await request(app)
    .post("/submit")
    .field("style", "dramatic-pose")
    .field("portraitContext", JSON.stringify(context))
    .attach("photo", highResolutionSource, "pair.jpg")
    .expect(200);
  assert.equal(calls, 1);
  assert.equal(uploads, 1);
  assert.equal(sourceWidth, 1024);
  assert.doesNotMatch(prompt, /IMAGE 2/);
  assert.match(prompt, /IDENTITY LOCK:/);
  assert.equal(response.body.output.generationMode, "ai");
  assert.equal(response.body.output.printStatus, "disabled");
  assert.match(response.body.output.postcard, /-postcard.jpg$/);
  assert.equal(response.body.output.tile, undefined);
  await request(app).get(response.body.output.postcard).expect(200);
});
test("invalid context is rejected before billing and a provider 422 still produces a postcard", async (t) => {
  let calls = 0;
  const app = await appFor(t, {
    async styleTransfer() {
      calls++;
      throw Object.assign(new Error("Unprocessable Entity"), { status: 422 });
    },
  });
  await request(app)
    .post("/submit")
    .field("style", "dramatic-pose")
    .field("portraitContext", JSON.stringify({ peopleCount: 5 }))
    .attach("photo", photo, "pair.jpg")
    .expect(400);
  assert.equal(calls, 0);
  const response = await request(app)
    .post("/submit")
    .field("style", "dramatic-pose")
    .field("portraitContext", JSON.stringify(context))
    .attach("photo", photo, "pair.jpg")
    .expect(200);
  assert.equal(calls, 1);
  assert.equal(response.body.output.generationMode, "local");
  assert.equal(response.body.output.fallbackReason, "error");
  assert.equal(response.body.output.compositionPending, true);
  await request(app).get(response.body.output.postcard).expect(200);
});

test("both treatments reach generation with the correct bottle and postcard palette", async (t) => {
  for (const treatment of ["blush", "pulse"]) {
    const spec = dramaticPoseSpec({peopleCount: 3, treatment});
    assert.equal(spec.aspectRatio, "2:3");
    assert.match(spec.prompt, /IDENTITY LOCK:/);
    assert.match(spec.prompt, /Include ALL of them exactly once/);
    assert.match(spec.prompt, /Never complete a cropped body by inventing a face/);
    assert.match(spec.prompt, /use only their own source face/);
    assert.match(spec.prompt, /no products, perfume bottles, text, logos/);
    assert.doesNotMatch(spec.prompt, /PRODUCT ACCURACY|IMAGE 2/);
    let prompt;
    const app = await appFor(t, {
      async upload() { return "https://test.invalid/reference.jpg"; },
      async edit(images, direction) {
        assert.equal(images.length, 1);
        prompt = direction;
        return `data:image/jpeg;base64,${photo.toString('base64')}`;
      },
    });
    const response = await request(app).post("/submit")
      .field("style", "dramatic-pose")
      .field("portraitContext", JSON.stringify({peopleCount: 1, treatment}))
      .attach("photo", photo, "guest.jpg").expect(200);
    assert.equal(response.body.output.styleLabel, treatment === "blush" ? "Lunar Blush" : "Lunar Pulse");
    assert.match(prompt, treatment === "blush" ? /powder-pink clouds/ : /Deep black-plum/);
    const postcard = await request(app).get(response.body.output.postcard).expect(200);
    const {data} = await sharp(postcard.body).extract({left: 10, top: 1790, width: 1, height: 1}).raw().toBuffer({resolveWithObject: true});
    assert.ok(Math.abs(data[0]-171)<5,"the AI photograph fills the background through the bottom edge");
  }
});

test("invalid treatment is rejected before image generation", async (t) => {
  const app = await appFor(t, {async styleTransfer() { assert.fail("must not call AI"); }});
  await request(app).post("/submit").field("style", "dramatic-pose")
    .field("portraitContext", JSON.stringify({treatment: "unknown"}))
    .attach("photo", photo, "guest.jpg").expect(400);
});
