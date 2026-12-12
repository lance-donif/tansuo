import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { requirementPage } from "../../src/cli/commands/context.ts";

propTest("context pages preserve mixed-language records across changes to the page budget", property(
  gen.tuple(gen.int({min:1,max:1100}), gen.int({min:2048,max:16384})),
  ([count, budget]) => {
    const rows = ["首", '试验🙂"\\\n'.repeat(count), "末"].map((title,i) => ({
      project:"demo", id:String(i), title, source:"资料",
    }));
    let cursor: string | undefined;
    const received = [];
    let buffer = "";
    let page = 0;
    do {
      const limit = page++ % 2 === 0 ? 2048 : budget;
      const raw = requirementPage(rows,limit,cursor);
      assert.ok(Buffer.byteLength(raw) <= limit);
      const data = JSON.parse(raw);
      if (data.items) received.push(...data.items);
      else {
        buffer += data.fragment;
        if (data.final) {
          received.push(JSON.parse(buffer));
          buffer = "";
        }
      }
      assert.notEqual(data.next,cursor);
      cursor = data.next;
      assert.ok(page < 64);
    } while (cursor);
    assert.deepEqual(received, rows);
  },
));
