"use client";
import { useEffect, useRef, useState } from "react";
import type { Roster, Team } from "@/lib/teams";
import { api } from "@/lib/client-api";

export default function TeamDialog({
  team,
  email,
  onClose,
  onChange,
}: {
  team: Team;
  email: string;
  onClose: () => void;
  onChange: () => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Roster | null>(null);
  const [choice, setChoice] = useState("");
  const [remove, setRemove] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const path = "teams/" + encodeURIComponent(team.id) + "/members";
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    const controller = new AbortController();
    api<Roster>(path, "GET", undefined, controller.signal)
      .then(setData)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => {
      controller.abort();
      d.close();
    };
  }, [path]);
  const update = async (action: "add" | "remove", target: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(path, "POST", { action, email: target });
      setChoice("");
      setRemove("");
      setNotice(
        action === "add"
          ? target + " joined " + team.name + "."
          : target + " was removed from " + team.name + ".",
      );
      await Promise.all([api<Roster>(path).then(setData), onChange()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to update the team.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog
      className="question-dialog team-dialog"
      ref={ref}
      aria-labelledby="team-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="team-head">
        <div>
          <div className="eyebrow">TEAM ACCESS</div>
          <h2 id="team-title">{team.name}</h2>
        </div>
        <button onClick={onClose} disabled={busy}>
          Close
        </button>
      </div>
      <p>
        Members can view each other’s existing and future projects, including
        plans, models and estimates. Owners can grant editing separately through
        Manage access.
      </p>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {!data && !error && <p role="status">Loading members…</p>}
      {data && (
        <>
          {data.adminEmail === email && (
            <div className="team-add">
              {data.candidates.length ? (
                <>
                  <label htmlFor="team-account">Add a current user</label>
                  <div className="team-picker">
                    <select
                      id="team-account"
                      disabled={busy}
                      value={choice}
                      onChange={(e) => setChoice(e.target.value)}
                    >
                      <option value="">Choose a pilot account…</option>
                      {data.candidates.map((e) => (
                        <option value={e} key={e}>
                          {e}
                        </option>
                      ))}
                    </select>
                    <button
                      className="primary"
                      disabled={!choice || busy}
                      onClick={() => update("add", choice)}
                    >
                      Add member
                    </button>
                  </div>
                </>
              ) : (
                <p>
                  No other pilot accounts are available. A pilot administrator
                  can grant access first.
                </p>
              )}
            </div>
          )}
          <h3>Members ({data.members.length})</h3>
          <ul>
            {data.members.map((e) => (
              <li key={e}>
                <div className="team-person">
                  <div>
                    <strong>{e}</strong>
                    {e === email && " (you)"}
                    <small>
                      {e === data.adminEmail ? "Team admin" : "Member"}
                    </small>
                  </div>
                  {data.adminEmail === email && e !== email && remove !== e && (
                    <button disabled={busy} onClick={() => setRemove(e)}>
                      Remove
                    </button>
                  )}
                </div>
                {remove === e && (
                  <div className="team-confirm">
                    <p>
                      Remove {e}? Team access ends in both directions. Direct
                      project permissions and pilot access stay in place.
                    </p>
                    <div className="actions">
                      <button disabled={busy} onClick={() => setRemove("")}>
                        Cancel
                      </button>
                      <button
                        className="danger"
                        disabled={busy}
                        onClick={() => update("remove", e)}
                      >
                        Remove member
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </dialog>
  );
}
