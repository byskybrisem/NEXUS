import test from "node:test";
import assert from "node:assert/strict";
import {demoFrames,DEMO_PROJECT} from "../app/src/demo.js";
test("public demo uses only synthetic projects and unique event IDs",()=>{const frames=demoFrames("2026-12-07T00:00:00.000Z",1),events=frames.flat();assert.ok(events.length>10);assert.ok(events.every(e=>e.project===DEMO_PROJECT&&(!e.path||e.path.startsWith(DEMO_PROJECT+"/"))));assert.equal(new Set(events.map(e=>e.id)).size,events.length);assert.ok(events.some(e=>e.op==="write"));assert.ok(events.some(e=>e.event==="agent_start"));assert.ok(events.some(e=>e.event==="test"));});
