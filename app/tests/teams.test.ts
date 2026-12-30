import { test } from "node:test";
import assert from "node:assert/strict";
import { openLocal, now } from "../src/lib/db";
import { setupFraaimeTeam } from "../src/lib/team-setup";
import {
  changeMember,
  myTeams,
  roster,
  visibleProjects,
} from "../src/lib/teams";
import { projectAccess } from "../src/lib/auth";
import { clarify } from "../src/lib/clarifications";
import type { Actor } from "../src/lib/access";

const lead: Actor = { email: "lead@example.com", role: "customer" };
const joe: Actor = { email: "joe@example.com", role: "reviewer" };
const sam: Actor = { email: "sam@example.com", role: "customer" };
const outsider: Actor = { email: "outside@example.com", role: "customer" };

test("roster is opt-in, limited to pilot users, and managed only by the team admin", async () => {
  const db = await openLocal();
  try {
    process.env.FRAAIME_LOCAL_MODE = "0";
    process.env.FRAAIME_TEAM_ADMIN_EMAIL = " LEAD@EXAMPLE.COM ";
    process.env.ADMIN_EMAILS = "site@example.com";
    await setupFraaimeTeam(db);
    await setupFraaimeTeam(db);
    for (const a of [lead, joe, sam, outsider])
      await db.query("INSERT INTO invitations VALUES($1,$2,$3)", [
        a.email,
        a.role,
        now(),
      ]);
    assert.deepEqual(await myTeams(db, lead), [
      { id: "fraaime", name: "Team Fraaime", admin: true, memberCount: 1 },
    ]);
    assert.deepEqual(await myTeams(db, joe), []);
    await assert.rejects(roster(db, "fraaime", outsider), { status: 404 });
    const list = await roster(db, "fraaime", lead);
    assert.deepEqual(list.members, [lead.email]);
    assert.deepEqual(list.candidates, [
      joe.email,
      outsider.email,
      sam.email,
      "site@example.com",
    ]);
    const add = (email: string, as = lead) =>
      changeMember(db, "fraaime", as, { action: "add", email });
    await assert.rejects(add("unknown@example.com"), { status: 400 });
    await add(" JOE@EXAMPLE.COM ");
    await add(joe.email);
    assert.deepEqual((await roster(db, "fraaime", joe)).candidates, []);
    assert.equal((await myTeams(db, joe))[0].admin, false);
    await assert.rejects(add(sam.email, joe), { status: 403 });
    await assert.rejects(
      add(sam.email, { email: "site@example.com", role: "admin" }),
      { status: 404 },
    );
    await assert.rejects(
      changeMember(db, "fraaime", lead, {
        action: "remove",
        email: lead.email,
      }),
      { status: 409 },
    );
    await changeMember(db, "fraaime", lead, {
      action: "remove",
      email: joe.email,
    });
    await assert.rejects(roster(db, "fraaime", joe), { status: 404 });
    assert.deepEqual(
      (await db.query("SELECT action FROM audit ORDER BY action")).rows,
      [{ action: "team.add" }, { action: "team.remove" }],
    );
    process.env.FRAAIME_TEAM_ADMIN_EMAIL = outsider.email;
    await assert.rejects(setupFraaimeTeam(db), /different admin/);
    assert.equal((await roster(db, "fraaime", lead)).adminEmail, lead.email);
  } finally {
    await db.close?.();
  }
});

test("team reads are mutual, owner-based and revoked immediately, preserving direct edits and separate teams", async () => {
  const db = await openLocal(),
    g = globalThis as typeof globalThis & { fraaimeDb?: Promise<typeof db> },
    old = g.fraaimeDb;
  g.fraaimeDb = Promise.resolve(db);
  try {
    process.env.FRAAIME_LOCAL_MODE = "0";
    process.env.FRAAIME_TEAM_ADMIN_EMAIL = lead.email;
    await setupFraaimeTeam(db);
    for (const a of [joe, sam, outsider])
      await db.query("INSERT INTO invitations VALUES($1,$2,$3)", [
        a.email,
        a.role,
        now(),
      ]);
    const create = (id: string, owner: Actor) =>
      db.query(
        "INSERT INTO projects(id,name,owner_email,created_at) VALUES($1,$1,$2,$3)",
        [id, owner.email, now()],
      );
    const list = async (user: Actor) =>
      (await visibleProjects(db, user)).map((p) => p.id).sort();
    await create("old", lead);
    await create("mine", joe);
    await create("foreign", outsider);
    await create("deleted", lead);
    await db.query(
      "UPDATE projects SET deleted_at='deleted' WHERE id='deleted'",
    );
    await db.query("INSERT INTO memberships VALUES('foreign',$1,'customer')", [
      lead.email,
    ]);
    assert.deepEqual(await list(joe), ["mine"]);
    await assert.rejects(projectAccess("old", joe), { status: 404 });
    for (const a of [joe, sam])
      await changeMember(db, "fraaime", lead, {
        action: "add",
        email: a.email,
      });
    await create("new", sam);
    assert.deepEqual(await list(joe), ["mine", "new", "old"]);
    assert.deepEqual(await list(sam), ["mine", "new", "old"]);
    assert.deepEqual(await list(lead), ["foreign", "mine", "new", "old"]);
    assert.deepEqual(await list(outsider), ["foreign"]);
    assert.equal((await projectAccess("old", joe)).shared_team, "Team Fraaime");
    await projectAccess("mine", lead);
    await projectAccess("new", joe);
    for (const action of ["edit", "manage", "review"] as const) {
      await assert.rejects(projectAccess("old", joe, action), { status: 404 });
      await assert.rejects(projectAccess("mine", lead, action), {
        status: 404,
      });
    }
    for (const id of ["deleted", "foreign"])
      await assert.rejects(projectAccess(id, joe), { status: 404 });
    await assert.rejects(
      clarify(db, "old", joe, { action: "answer", id: "x", text: "test" }),
      { status: 404 },
    );
    await db.query("INSERT INTO memberships VALUES('old',$1,'reviewer')", [
      joe.email,
    ]);
    await projectAccess("old", joe, "edit");
    await projectAccess("old", joe, "review");
    await assert.rejects(projectAccess("old", joe, "manage"), { status: 404 });
    await db.query("INSERT INTO teams VALUES('other','Other team',$1,$2)", [
      outsider.email,
      now(),
    ]);
    await db.query(
      "INSERT INTO team_members VALUES('other',$1,$3),('other',$2,$3)",
      [outsider.email, sam.email, now()],
    );
    assert.deepEqual(await list(outsider), ["foreign", "new"]);
    await assert.rejects(projectAccess("mine", outsider), { status: 404 });
    await changeMember(db, "fraaime", lead, {
      action: "remove",
      email: joe.email,
    });
    assert.deepEqual(await list(joe), ["mine", "old"]);
    await assert.rejects(projectAccess("new", joe), { status: 404 });
    await assert.rejects(projectAccess("mine", lead), { status: 404 });
    await projectAccess("old", joe, "edit");
    await projectAccess("mine", joe, "manage");
  } finally {
    g.fraaimeDb = old;
    await db.close?.();
  }
});
