import { z } from "zod";
import type { Database } from "./db";
import { localMode, localEmail } from "./config";

// Run on local initialization and explicitly during hosted migration.
// An environment change must never silently transfer an existing team.
export async function setupFraaimeTeam(db: Database) {
  const configured = process.env.FRAAIME_TEAM_ADMIN_EMAIL?.trim().toLowerCase();
  const admin =
    !configured && localMode() ? localEmail() : z.email().parse(configured);
  await db.transaction(async (tx) => {
    const created = new Date().toISOString();
    await tx.query(
      "INSERT INTO teams(id,name,admin_email,created_at) VALUES('fraaime','Team Fraaime',$1,$2) ON CONFLICT(id) DO NOTHING",
      [admin, created],
    );
    const {
      rows: [team],
    } = await tx.query<{ admin_email: string }>(
      "SELECT admin_email FROM teams WHERE id='fraaime' FOR UPDATE",
    );
    if (team.admin_email !== admin)
      throw Error(
        "Team Fraaime already has a different admin. Check the team configuration.",
      );
    await tx.query(
      "INSERT INTO team_members(team_id,email,added_at) VALUES('fraaime',$1,$2) ON CONFLICT DO NOTHING",
      [admin, created],
    );
  });
}
