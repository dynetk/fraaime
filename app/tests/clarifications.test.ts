import assert from "node:assert/strict";
import test from "node:test";
import { openLocal, now } from "../src/lib/db";
import { questions, clarify } from "../src/lib/clarifications";
import { saveRevision } from "../src/lib/revisions";
import { blankModel } from "../src/lib/model";

test("Only explicit project questions reach customers and answers require separate estimator review", async () => {
  const db = await openLocal();
  const owner = { email: "estimator", role: "reviewer" } as const;
  const customer = { email: "client", role: "customer" } as const;
  try {
    for (const id of ["a", "b"])
      await db.query(
        "INSERT INTO projects(id,name,owner_email,created_at) VALUES($1,'Example','estimator',$2)",
        [id, now()],
      );
    await db.query(
      "INSERT INTO memberships(project_id,email,role) VALUES('a','client','customer')",
    );
    const model = blankModel("Review");
    const revisionId = await saveRevision(db, "a", null, model, owner.email);
    const ask = {
      action: "ask",
      text: "Which finish do you prefer?",
      revisionId,
    };
    assert.deepEqual(await questions(db, "a"), []);
    await assert.rejects(clarify(db, "b", owner, ask), /Save the model/);
    await assert.rejects(clarify(db, "a", customer, ask), /estimators/);
    await assert.rejects(
      clarify(db, "a", { ...customer, role: "reviewer" }, ask),
      /estimators/,
    );
    await clarify(db, "a", owner, ask);
    await assert.rejects(clarify(db, "a", owner, ask), /already open/);
    const [{ id }] = await questions(db, "a");
    const answer = { action: "answer", id, text: "Oak" };
    await assert.rejects(clarify(db, "b", customer, answer), /unavailable/);
    await assert.rejects(clarify(db, "a", owner, answer), /customers/);
    await clarify(db, "a", customer, answer);
    await assert.rejects(clarify(db, "a", customer, answer), /no longer/);
    assert.equal((await questions(db, "a"))[0].answer, "Oak");
    await assert.rejects(
      saveRevision(db, "a", revisionId, model, owner.email, true),
      /outstanding customer/,
    );
    const close = { action: "close", id };
    await assert.rejects(clarify(db, "a", customer, close), /estimators/);
    await clarify(db, "a", owner, close);
    assert.equal((await questions(db, "a"))[0].closed, true);
    await assert.rejects(clarify(db, "a", customer, answer), /no longer/);
    await saveRevision(db, "a", revisionId, model, owner.email, true);
    assert.deepEqual(await questions(db, "b"), []);
  } finally {
    await db.close?.();
  }
});
