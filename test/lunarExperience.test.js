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
test("the medium campaign prompt keeps source guests recognizable and uses the estimated count", () => {
  for (const peopleCount of [1, 2, 4]) {
    const spec = dramaticPoseSpec({ peopleCount, treatment: "pulse" });
    assert.equal(spec.aspectRatio, "2:3");
    assert.match(spec.id, /v26$/);
    assert.match(spec.prompt, new RegExp(`The booth estimates ${peopleCount} guests`));
    assert.match(spec.prompt, /more than half their face visible exactly once/);
    assert.match(spec.prompt, /Avoid adding, merging or duplicating faces/);
    assert.match(spec.prompt, /Ignore incidental people behind the posing group/);
    assert.match(spec.prompt, /Keep foreground guests posing in the group even when each occupies less than half the width/);
    assert.match(spec.prompt, /Keep every guest recognizable and distinct/);
  }
  assert.throws(() => dramaticPoseSpec({ peopleCount: 5 }));
  assert.throws(() => dramaticPoseSpec({ peopleCount: 2, affinities: ["pulse"] }));
});

test("both medium prompts retain editorial, wardrobe and tabletop constraints", () => {
  for (const treatment of ["blush", "pulse"]) {
    const { prompt } = dramaticPoseSpec({ peopleCount: 3, treatment });
    assert.match(prompt, /relaxed, serious expressions/);
    assert.match(prompt, /fully clothed, nonsexual and age-appropriate/);
    assert.match(prompt, /Complete cropped shoulders, clothed bodies and missing facial edges/);
    assert.match(prompt, /every face right of center/);
    assert.match(prompt, /highest hairline at least 30% from the top/);
    assert.match(prompt, /left half and the upper 30% clear/);
    assert.match(prompt, /perfectly horizontal rear edge/);
    assert.match(prompt, /Keep the table empty and the camera level/);
    assert.match(prompt, /no perfume bottles, props, product shadows, text, graphics, logos or watermark/);
    assert.doesNotMatch(prompt, /IMAGE 2|PRODUCT ACCURACY/);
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
  assert.match(prompt, /Keep every guest recognizable and distinct/);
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
    assert.match(prompt, treatment === "blush" ? /powder-pink clouds/ : /black-plum atmosphere/);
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
