import { z } from "zod";
import { type Actor, HttpError } from "./access";
import { adminEmails } from "./config";
import { audit, now, type Database, type Queryable } from "./db";

export type Team = {
  id: string;
  name: string;
  admin: boolean;
  memberCount: number;
};
export type Roster = {
  adminEmail: string;
  members: string[];
  candidates: string[];
};

export async function myTeams(db: Queryable, user: Actor): Promise<Team[]> {
  const { rows } = await db.query<Team>(
    `SELECT t.id,t.name,t.admin_email=$1 AS admin,
        (SELECT count(*)::int FROM team_members WHERE team_id=t.id) AS "memberCount"
     FROM teams t JOIN team_members m ON m.team_id=t.id
     WHERE m.email=$1 ORDER BY t.name,t.id`,
    [user.email],
  );
  return rows;
}

async function rosterAccess(
  db: Queryable,
  id: string,
  user: Actor,
  lock = false,
) {
  const {
    rows: [team],
  } = await db.query<{ admin_email: string }>(
    `SELECT t.admin_email FROM teams t JOIN team_members m ON t.id=m.team_id
     WHERE t.id=$1 AND m.email=$2 ${lock ? "FOR UPDATE OF t" : ""}`,
    [id, user.email],
  );
  if (!team) throw new HttpError(404, "Team not found.");
  return team.admin_email;
}

// These are the same accounts eligible for verified sign-in in auth.ts.
async function pilotEmails(db: Queryable) {
  const { rows } = await db.query<{ email: string }>(
    "SELECT email FROM invitations",
  );
  return new Set([...adminEmails(), ...rows.map((r) => r.email)]);
}

export async function roster(
  db: Queryable,
  id: string,
  user: Actor,
): Promise<Roster> {
  const adminEmail = await rosterAccess(db, id, user);
  const { rows } = await db.query<{ email: string }>(
    "SELECT email FROM team_members WHERE team_id=$1 ORDER BY email",
    [id],
  );
  const members = rows.map((r) => r.email);
  const candidates =
    adminEmail === user.email
      ? [...(await pilotEmails(db))]
          .filter((email) => !members.includes(email))
          .sort()
      : [];
  return { adminEmail, members, candidates };
}

const change = z
  .object({
    action: z.enum(["add", "remove"]),
    email: z.string().trim().toLowerCase().email(),
  })
  .strict();
export async function changeMember(
  db: Database,
  id: string,
  user: Actor,
  input: unknown,
) {
  const { action, email } = change.parse(input);
  await db.transaction(async (tx) => {
    const admin = await rosterAccess(tx, id, user, true);
    if (admin !== user.email)
      throw new HttpError(403, "Only the team admin can change membership.");
    if (email === admin)
      throw new HttpError(409, "The team admin must remain a member.");
    if (action === "add" && !(await pilotEmails(tx)).has(email))
      throw new HttpError(400, "Choose a current pilot account.");
    const result =
      action === "add"
        ? await tx.query(
            "INSERT INTO team_members(team_id,email,added_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING email",
            [id, email, now()],
          )
        : await tx.query(
            "DELETE FROM team_members WHERE team_id=$1 AND email=$2 RETURNING email",
            [id, email],
          );
    if (result.rows.length)
      await audit(tx, user.email, "team." + action, null, {
        teamId: id,
        email,
      });
  });
}

// Join on the owner only. A project shared directly with a teammate never
// becomes visible through that teammate. The scalar subquery avoids duplicates
// when two people share more than one team.
export const projectVisibility = `
  SELECT p.*, direct.role AS membership,
    (SELECT t.name FROM team_members me
       JOIN team_members owner ON owner.team_id=me.team_id
       JOIN teams t ON t.id=me.team_id
       WHERE me.email=$1 AND owner.email=p.owner_email
       ORDER BY t.id LIMIT 1) AS shared_team
  FROM projects p
  LEFT JOIN memberships direct ON direct.project_id=p.id AND direct.email=$1
  WHERE p.deleted_at IS NULL`;

export async function visibleProjects(db: Queryable, user: Actor) {
  const { rows } = await db.query(
    `SELECT * FROM (${projectVisibility}) accessible
      WHERE owner_email=$1 OR $2='admin' OR membership IS NOT NULL OR shared_team IS NOT NULL
      ORDER BY created_at DESC,id`,
    [user.email, user.role],
  );
  return rows;
}
