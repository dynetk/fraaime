"use client";
import { useCallback, useEffect, useState, useMemo, useRef } from "react";
import dynamic from "next/dynamic";
import { useDialog } from "./useDialog";
import { api, ApiError } from "@/lib/client-api";
import type { Team } from "@/lib/teams";
import ModelExport from "./ModelExport";
import TeamDialog from "./TeamDialog";
import CustomerQuestions from "./CustomerQuestions";
import type { Question } from "@/lib/clarifications";
import ModelFindings from "./ModelFindings";
import { modelFindings, recordReview } from "@/lib/model-findings";
import Brand from "./Brand";
import ImportProgress from "./ImportProgress";
import PlanProcessing from "./PlanProcessing";
import {
  processingAttempts,
  completedDraft,
  isProcessing,
  type ProcessingJob as Job,
} from "@/lib/processing-jobs";
import EstimatePanel from "./EstimatePanel";
import { RoofSolidInspector } from "./RoofSolidInspector";
import { roofFeatureItems } from "@/lib/roof-features";
import type { resolveRoofEvidence } from "@/lib/roof-evidence";
import { roofOpenings } from "@/lib/roof-openings";
import { modelTrusses, generateTrusses } from "@/lib/trusses";
import TrussPanel, { TrussSelection } from "./TrussPanel";
import PanelConnections from "./PanelConnections";
import PartitionFit from "./PartitionFit";
import ConcreteSlabOption from "./ConcreteSlabOption";
import { concreteSlabLevels, isSlabFraming } from "@/lib/concrete-slab";
import { MOCK_ESTIMATE_SETTINGS } from "@/lib/estimate-settings";
import { currentModelSnapshot } from "@/lib/model-snapshot";
import {
  BuildingModel,
  blankModel,
  ModelSchema,
  formatFeet,
  feet,
  length,
} from "@/lib/model";
import {
  addElement,
  levelForAddition,
  removeElement,
  transformElement,
} from "@/lib/editing";
import {
  addBracingToCustomWalls,
  editWallMember,
  resetWallFraming,
} from "@/lib/framing";
import type { Manifest } from "@/lib/worker";
import {
  selectedPlanPages,
  sheetKind,
  needsTitleOcr,
  suggestedPlanPages,
  SHELL_SHEET_KINDS,
  MAX_SHELL_PAGES,
  selectionWarnings,
  optionalSheetPages,
  isUnclassifiedSheet,
} from "@/lib/sheet-selection";
const Viewer = dynamic(() => import("./ModelViewer"), {
  ssr: false,
  loading: () => <div className="canvas loading">Opening model…</div>,
});
const Walkthrough = dynamic(() => import("./Walkthrough"), {
  ssr: false,
  loading: () => <div className="canvas loading">Opening walkthrough…</div>,
});
type Project = {
  id: string;
  name: string;
  head_id: string | null;
  owner_email: string;
  shared_team: string | null;
  membership: string | null;
};
type Detail = {
  canEdit: boolean;
  canManage: boolean;
  canReview: boolean;
  questions: Question[];
  project: Project;
  plans: {
    id: string;
    filename: string;
    manifest: Manifest | null;
    size_bytes: number;
  }[];
  jobs: Job[];
  revisions: {
    id: string;
    kind: string;
    job_id?: string | null;
    reviewed: boolean;
    created_at: string;
  }[];
  members: { email: string; role: string }[];
};
export default function Studio() {
  const { prompt, confirm, dialog } = useDialog();
  const [trussSelection, setTrussSelection] = useState<"member" | "assembly">(
    "member",
  );
  const [session, setSession] = useState<{
    local: boolean;
    user: { email: string; role: string };
    aiConfigured: boolean;
    workerConfigured: boolean;
    shellFusion: boolean;
  } | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamDialog, setTeamDialog] = useState<Team | null>(null);
  const [projects, setProjects] = useState<Project[]>([]),
    [projectId, setProjectId] = useState(""),
    [detail, setDetail] = useState<Detail | null>(null),
    [model, setModel] = useState<BuildingModel>(blankModel()),
    [baseId, setBaseId] = useState<string | null>(null),
    [viewedRevision, setViewedRevision] = useState<string | null>(null);
  const [past, setPast] = useState<BuildingModel[]>([]),
    [future, setFuture] = useState<BuildingModel[]>([]),
    [dirty, setDirty] = useState(false),
    [selected, setSelected] = useState<string | null>(null),
    [mode, setMode] = useState<"translate" | "rotate" | "scale">("translate"),
    [levelId, setLevelId] = useState(""),
    [roofVisible, setRoofVisible] = useState(true),
    [framing, setFraming] = useState(true),
    [top, setTop] = useState(false);
  const [tab, setTab] = useState<
      "model" | "walkthrough" | "sheets" | "schedule" | "estimate" | "review"
    >("model"),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [pageSelections, setPageSelections] = useState<Record<string, number[]>>(
      {},
    ),
    [source, setSource] = useState<{
      tag?: string;
      planId: string;
      page: number;
      region?: number[] | null;
    } | null>(null);
  const [optionalOnly, setOptionalOnly] = useState<Record<string, boolean>>({});
  const settings = model.estimate ?? MOCK_ESTIMATE_SETTINGS;
  const spacing = settings.spacingMm;
  const setSpacing = (value: number) =>
    change({
      ...model,
      estimate: {
        ...settings,
        spacingMm: value as 406.4 | 609.6,
      },
    });
  const selections = Object.fromEntries(
    (detail?.plans ?? []).map((plan) => [
      plan.id,
      selectedPlanPages(
        plan.manifest,
        pageSelections[plan.id],
        processingAttempts(detail?.jobs ?? [], plan.id)[0]?.pages,
        session?.shellFusion ? MAX_SHELL_PAGES : 30,
      ),
    ]),
  );
  const optionalByPlan = Object.fromEntries(
    (detail?.plans ?? []).map((plan) => [
      plan.id,
      optionalSheetPages(plan.manifest, selections[plan.id] ?? []),
    ]),
  );
  const readOnly = detail?.canEdit === false;
  const loadProjects = useCallback(async () => {
    const [list, groups] = await Promise.all([
      api<Project[]>("projects"),
      api<Team[]>("teams"),
    ]);
    setProjects(list);
    setTeams(groups);
  }, []);
  useEffect(() => {
    if (!session) return;
    const reload = () => {
      if (!document.hidden) void loadProjects().catch(() => {});
    };
    const timer = setInterval(reload, 30000);
    document.addEventListener("visibilitychange", reload);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", reload);
    };
  }, [session, loadProjects]);
  const [offline, setOffline] = useState(false);
  const [checkedAt, setCheckedAt] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [pinned, setPinned] = useState(false);
  const [loadingFailed, setLoadingFailed] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const known = useRef(new Set<string>());
  const requests = useRef(0);
  const editorVersion = useRef(0);
  const currentProject = useRef("");
  const refresh = useCallback(async () => {
    if (!projectId || currentProject.current !== projectId) return;
    const n = ++requests.current;
    try {
      const d = await api<Detail>(
        "projects/" + projectId,
        "GET",
        undefined,
        AbortSignal.timeout(20000),
      );
      if (n !== requests.current || currentProject.current !== projectId)
        return;
      setDetail(d);
      setCheckedAt(Date.now());
      setOffline(false);
      // A first successful job can create the project's initial edit token
      // while a user is drawing on an empty canvas. Keep those edits saveable.
      if (
        d.project.head_id &&
        d.revisions.some(
          (r) =>
            r.id === d.project.head_id &&
            r.kind === "ai" &&
            !known.current.has(r.id),
        )
      )
        setBaseId((previous) => previous ?? d.project.head_id);
      const candidate = completedDraft(d.revisions, d.jobs, known.current);
      if (candidate) {
        known.current.add(candidate);
        setLoadingFailed(false);
        setPending(candidate);
      }
    } catch (err) {
      if (n !== requests.current || currentProject.current !== projectId)
        return;
      if (
        readOnly &&
        err instanceof ApiError &&
        [401, 403, 404].includes(err.status)
      ) {
        currentProject.current = "";
        editorVersion.current++;
        setProjectId("");
        setDetail(null);
        setSource(null);
        setModel(blankModel());
        setPast([]);
        setFuture([]);
        setPending(null);
        setDirty(false);
        setProjects((list) => list.filter((p) => p.id !== projectId));
        setError("This project is no longer available to your account.");
        void loadProjects().catch(() => {});
      } else setOffline(true);
    }
  }, [projectId, loadProjects, readOnly]);
  useEffect(() => {
    api("session")
      .then((s) => {
        setSession(s);
        return loadProjects();
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    if (!projectId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await refresh();
      if (!stopped) timer = setTimeout(poll, 4000);
    };
    const resume = () => {
      if (!document.hidden) void refresh();
    };
    timer = setTimeout(poll, 4000);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, [projectId, refresh]);

  const showModel = useCallback(
    (r: { model: BuildingModel; id: string } | null, head: string | null) => {
      editorVersion.current++;
      setModel(r?.model ?? blankModel());
      setViewedRevision(r?.id ?? null);
      setBaseId(head);
      setPast([]);
      setFuture([]);
      setDirty(false);
      setSelected(null);
      setLevelId("");
      setSource(null);
      setPending((old) => (old === r?.id ? null : old));
    },
    [],
  );
  const chooseProject = async (id: string) => {
    if (dirty && !(await confirm("Discard unsaved edits?"))) return;
    const version = ++editorVersion.current;
    const d = await api<Detail>("projects/" + id);
    const latest = d.revisions[0]?.id;
    const r = latest
      ? await api("projects/" + id + "/model?revision=" + latest)
      : null;
    if (version !== editorVersion.current) return;
    requests.current++;
    currentProject.current = id;
    known.current = new Set(d.revisions.map((r) => r.id));
    setOffline(false);
    setCheckedAt(Date.now());
    setPending(null);
    setPinned(false);
    setLoadingFailed(false);
    setProjectId(id);
    setDetail(d);
    setTab("model");
    setError("");
    showModel(r, d.project.head_id);
  };

  const protectedView = dirty
    ? "Your unsaved changes are still open. Save them before switching."
    : pinned
      ? "You’re viewing a selected revision."
      : source || dialog || !["model", "sheets"].includes(tab)
        ? "Your current view is still open."
        : "";
  const head = detail?.project.head_id ?? null;
  const latestId = detail?.revisions[0]?.id;
  const switchRevision = async (id: string) => {
    if (
      dirty &&
      !(await confirm("Discard unsaved edits and open the selected revision?"))
    )
      return;
    const version = ++editorVersion.current;
    const r = await api("projects/" + projectId + "/model?revision=" + id);
    if (version !== editorVersion.current) return;
    if (!r?.model) throw new Error("This revision is unavailable.");
    setPinned(id !== latestId);
    showModel(r, head);
    setTab("model");
  };
  useEffect(() => {
    if (
      !pending ||
      busy ||
      protectedView ||
      loadingFailed ||
      pending !== latestId
    )
      return;
    const version = editorVersion.current;
    let active = true;
    const controller = new AbortController();
    api(
      "projects/" + projectId + "/model?revision=" + pending,
      "GET",
      undefined,
      AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
    )
      .then((r) => {
        if (!active || version !== editorVersion.current) return;
        if (r?.id !== pending || !r.model)
          throw new Error("Draft is unavailable");
        showModel(r, head);
        setTab("model");
        setNotice(
          "3D draft ready · Open Review to check framing and estimate details.",
        );
        requestAnimationFrame(() =>
          document.querySelector(".notice")?.scrollIntoView({ block: "start" }),
        );
      })
      .catch(() => {
        if (active) setLoadingFailed(true);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    pending,
    busy,
    protectedView,
    loadingFailed,
    projectId,
    head,
    latestId,
    showModel,
  ]);
  const processing = detail?.jobs.some(isProcessing);
  const showProgress = async () => {
    await refresh();
    requestAnimationFrame(() =>
      document
        .querySelector(".import-progress")
        ?.scrollIntoView({ block: "start" }),
    );
  };
  const title = processing
    ? "Processing plans"
    : pending || notice.startsWith("3D draft ready")
      ? "3D draft ready"
      : detail?.jobs[0]?.state === "needs_selection"
        ? "Choose sheets"
        : "";
  useEffect(() => {
    if (!title) return;
    const old = document.title;
    document.title = title + " · Fraaime";
    return () => {
      document.title = old;
    };
  }, [title]);
  const change = useCallback(
    (next: BuildingModel) => {
      if (readOnly) return;
      const parsed = ModelSchema.safeParse(next);
      if (!parsed.success) {
        setError("That edit is outside supported model limits.");
        return;
      }
      try {
        modelTrusses(parsed.data);
      } catch (e) {
        setError(
          e instanceof Error ? e.message : "Unable to generate trusses.",
        );
        return;
      }
      editorVersion.current++;
      setPast((p) => [...p.slice(-49), model]);
      setFuture([]);
      setModel(parsed.data);
      setDirty(true);
      setNotice("");
    },
    [model, readOnly],
  );
  const undo = () => {
    if (!past.length) return;
    editorVersion.current++;
    setFuture((f) => [model, ...f]);
    setModel(past[past.length - 1]);
    setPast((p) => p.slice(0, -1));
    setDirty(true);
  };
  const redo = () => {
    if (!future.length) return;
    editorVersion.current++;
    setPast((p) => [...p, model]);
    setModel(future[0]);
    setFuture((f) => f.slice(1));
    setDirty(true);
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (readOnly || teamDialog || tab === "walkthrough") return;
      if ((e.target as HTMLElement).closest("dialog,input,textarea,select")) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (e.key === "w") setMode("translate");
      else if (e.key === "e") setMode("rotate");
      else if (e.key === "r") setMode("scale");
      else if (e.key === "Delete" && selected && !skylight && !feature)
        change(removeElement(model, selected));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  };
  const create = async (sample = false) => {
    const name = await prompt(
      "Project name",
      sample ? "Sample courtyard house" : "",
    );
    if (!name) return;
    await run(async () => {
      const p = await api("projects", "POST", { name, sample });
      await loadProjects();
      await chooseProject(p.id);
    });
  };
  const save = async (review = false) =>
    run(async () => {
      const version = ++editorVersion.current;
      const snapshot = currentModelSnapshot(model);
      const r = await api(
        `projects/${projectId}/${review ? "review" : "model"}`,
        "POST",
        { baseId, model: snapshot },
      );
      setModel((current) => (current === model ? snapshot : current));
      setBaseId(r.id);
      setViewedRevision(r.id);
      if (version === editorVersion.current) setDirty(false);
      setPinned(false);
      setNotice(
        review
          ? "Model marked reviewed. This is not engineering approval."
          : "Revision saved to the project.",
      );
      await refresh();
    });
  const upload = async (file: File) =>
    run(async () => {
      try {
        setUploadProgress(0);
        setNotice("Registering upload…");
        const p = await api("uploads", "POST", {
          projectId,
          filename: file.name,
          size: file.size,
        });
        if (p.local) {
          setNotice("Uploading PDF…");
          const r = await fetch(`/api/plans/${p.planId}/local`, {
            method: "PUT",
            body: file,
            headers: { "Content-Type": "application/pdf" },
          });
          if (!r.ok) throw new Error((await r.json()).error);
        } else {
          const { upload } = await import("@vercel/blob/client");
          await upload(p.key, file, {
            access: "private",
            handleUploadUrl: "/api/blob-upload",
            multipart: true,
            onUploadProgress: ({ percentage }) => {
              setUploadProgress(percentage);
              setNotice(`Uploading ${Math.round(percentage)}%…`);
            },
          });
        }
        setUploadProgress(100);
        setNotice("Upload stored. Starting sheet indexing…");
        await api(`plans/${p.planId}/complete`, "POST", {});
        await showProgress();
        setTab("sheets");
      } finally {
        setNotice("");
        setUploadProgress(null);
      }
    });
  const add = (kind: string, x?: number, z?: number) => {
    const l = levelForAddition(model, levelId, kind);
    if (!l && kind !== "floor") {
      setError("Add a floor first.");
      return;
    }
    if (kind === "truss" && l) {
      setFraming(true);
      if (x === undefined && l.outline.length) {
        const xs = l.outline.map((p) => p[0]),
          zs = l.outline.map((p) => p[1]);
        x = (Math.min(...xs) + Math.max(...xs)) / 2;
        z = Math.min(...zs) + (Math.max(...zs) - Math.min(...zs)) / 4;
        while (
          model.components.some(
            (c) =>
              c.levelId === l.id &&
              c.kind === "truss" &&
              c.center[0] === x &&
              c.center[1] === z,
          )
        )
          z += spacing;
      }
    }
    if (kind === "roof") setRoofVisible(true);
    const result = addElement(model, kind, l?.id ?? "", x ?? 0, z ?? 0);
    change(result.model);
    setSelected(result.id);
  };
  const skylights = useMemo(
    () =>
      model.roofs.flatMap((r) =>
        roofOpenings(model, r).filter((o) => o.skylight),
      ),
    [model],
  );
  const linkedCount = skylights.filter((o) => o.match).length;
  const features = useMemo(() => roofFeatureItems(model), [model]);
  const feature = features.find((f) => f.id === selected);
  const needsEvidence =
    !dirty &&
    (skylights.some((o) => !o.roof.skylightMatches?.length) ||
      ((!features.length ||
        (!features.some((f) => f.solid) &&
          features.some(
            (f) => f.kind === "chimney" || f.kind === "parapet",
          ))) &&
        model.roofs.some(
          (r) => r.surface !== "roof-deck" && r.evidence.length,
        )));
  const [matching, setMatching] = useState(false);
  // Older drafts can lack PDF word positions. Read the saved revision's
  // evidence in the background without starting a job or creating an edit.
  useEffect(() => {
    if (!projectId || !viewedRevision || !needsEvidence) {
      setMatching(false);
      return;
    }
    const revision = editorVersion.current;
    const controller = new AbortController();
    setMatching(true);
    api<Awaited<ReturnType<typeof resolveRoofEvidence>>>(
      "projects/" +
        projectId +
        "/roof-evidence?revision=" +
        encodeURIComponent(viewedRevision),
      "GET",
      undefined,
      controller.signal,
    )
      .then(({ links, features }) => {
        if (
          controller.signal.aborted ||
          revision !== editorVersion.current ||
          (!links.length && !features.length)
        )
          return;
        setModel((current) => ({
          ...current,
          ...(features.length ? { roofFeatures: features } : {}),
          roofs: current.roofs.map((roof) => {
            const link = links.find((l) => l.roofId === roof.id);
            return link ? { ...roof, skylightMatches: link.matches } : roof;
          }),
        }));
      })
      .catch(() => {
        /* Leave the size candidates available for manual review. */
      })
      .finally(() => {
        if (!controller.signal.aborted) setMatching(false);
      });
    return () => controller.abort();
  }, [projectId, viewedRevision, needsEvidence]);
  const skylight = skylights.find((o) => o.id === selected);
  const selectElement = (id: string) => {
    const opening = skylights.find((o) => o.id === id);
    const location = features.find((f) => f.id === id)?.location;
    const roof =
      opening?.roof ?? model.roofs.find((r) => r.id === location?.roofId);
    if (roof) {
      setRoofVisible(true);
      if (levelId && levelId !== roof.levelId) setLevelId(roof.levelId);
    }
    setSelected(id || null);
  };
  const featureOptions = features.map((f) => (
    <option key={f.id} value={f.id}>
      {f.label}
      {f.hidden ? " · hidden" : f.location ? "" : " · drawing only"}
    </option>
  ));
  const skylightOptions = (roofId?: string) =>
    skylights
      .filter((o) => !roofId || o.roof.id === roofId)
      .map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
          {!o.match && o.tags.length ? " · " + o.tags.join(" / ") : ""}
          {model.roofs.length > 1 ? " · " + o.roof.label : ""}
        </option>
      ));
  const trussElements = useMemo(
    () => (model.trussZones ?? []).flatMap((z) => generateTrusses(z)),
    [model],
  );
  const selectedTruss =
    !!selected &&
    (model.trussZones?.some((z) => z.id === selected) ||
      trussElements.some((m) => m.id === selected || m.trussId === selected));
  const element = [
    ...model.walls,
    ...model.openings,
    ...model.levels,
    ...model.components,
    ...model.roofs,
  ].find((e) => e.id === selected);
  const patch = (updates: Record<string, unknown>) => {
    const selectedWall = model.walls.find((w) => w.id === selected);
    if (selectedWall && ("height" in updates || "thickness" in updates)) {
      change(
        transformElement(model, selectedWall.id, {
          dx: 0,
          dy: 0,
          dz: 0,
          rotation: 0,
          sx: 1,
          sy:
            "height" in updates
              ? Number(updates.height) / selectedWall.height
              : 1,
          sz:
            "thickness" in updates
              ? Number(updates.thickness) / selectedWall.thickness
              : 1,
        }),
      );
      return;
    }
    const next = structuredClone(model);
    for (const items of [
      next.walls,
      next.openings,
      next.levels,
      next.components,
      next.roofs,
    ]) {
      const e = items.find((e) => e.id === selected);
      if (e) Object.assign(e, updates);
    }
    change(next);
  };
  const wall = model.walls.find((w) => w.id === selected),
    opening = model.openings.find((o) => o.id === selected),
    component = model.components.find((c) => c.id === selected),
    level = model.levels.find((l) => l.id === selected);
  const framingAssembly = model.framingAssemblies?.find(
    (a) => a.wallId === selected || a.componentIds.includes(selected ?? ""),
  );
  const field = (
    label: string,
    value: number,
    onChange: (n: number) => void,
  ) => (
    <label className="field" key={label}>
      {label} <span>ft</span>
      <input
        type="number"
        step="0.125"
        value={Math.round(feet(value) * 10000) / 10000}
        onChange={(e) => {
          if (e.target.value !== "") onChange(Number(e.target.value) * 304.8);
        }}
      />
    </label>
  );
  const [inviteRole, setInviteRole] = useState("customer");
  const [memberRole, setMemberRole] = useState("customer");
  const canReview =
    detail?.canReview ??
    (session?.user.role === "admin" || session?.user.role === "reviewer");
  const questions = detail?.questions ?? [];
  const pendingQuestions = questions.filter((q) => !q.closed);
  const toAnswer = pendingQuestions.filter((q) => !q.answer).length;
  const questionAction = async (
    action: "ask" | "answer" | "close",
    id?: string,
  ) => {
    const text =
      action === "close"
        ? await confirm("Close this question for everyone on this project?")
        : await prompt(
            action === "ask"
              ? "Question for the customer · visible to all project members"
              : "Your answer · visible to all project members",
          );
    if (!text) return;
    await run(async () => {
      await api("projects/" + projectId + "/clarifications", "POST", {
        action,
        id,
        text,
        revisionId: viewedRevision,
      });
      await refresh();
      setNotice(
        action === "close"
          ? "Question closed."
          : action === "answer"
            ? "Answer saved."
            : "Question posted in this project.",
      );
    });
  };
  const reviewSummary = useMemo(() => modelFindings(model), [model]),
    unresolved = reviewSummary.actions,
    validation = reviewSummary.validation,
    hasErrors = validation.some((i) => i.severity === "error");
  return (
    <div className="app-shell">
      {dialog}
      {teamDialog && session && (
        <TeamDialog
          team={teamDialog}
          email={session.user.email}
          onChange={loadProjects}
          onClose={() => setTeamDialog(null)}
        />
      )}
      <header className="masthead">
        <Brand />
        <div className="mastnote">
          PROJECT STUDIO <span>INVITED PILOT</span>
        </div>
        <div className="account">
          {session?.local
            ? "Local development"
            : session?.user.email || "Private workspace"}{" "}
          <a href="/sign-in">Account</a>
        </div>
      </header>
      {session?.local && (
        <div className="local-note">
          Local workspace · Google login and paid AI are disabled until
          configured. Project files stay on this computer.
        </div>
      )}
      <div className="workspace">
        <aside className="projects">
          {teams.map((team) => (
            <button
              className="team-link"
              key={team.id}
              onClick={() => setTeamDialog(team)}
            >
              <strong>{team.name}</strong>
              <small>
                {team.memberCount}{" "}
                {team.memberCount === 1 ? "member" : "members"} ·{" "}
                {team.admin ? "Manage team" : "View team"}
              </small>
            </button>
          ))}
          <div className="section-label">YOUR PROJECTS</div>
          <button className="primary" onClick={() => create()}>
            ＋ New project
          </button>
          {(["mine", "team", "other"] as const).map((group) => {
            const items = projects.filter(
              (p) =>
                (p.owner_email === session?.user.email
                  ? "mine"
                  : p.shared_team
                    ? "team"
                    : "other") === group,
            );
            if (!items.length) return null;
            return (
              <div key={group} className="project-group">
                {group !== "mine" && (
                  <div className="section-label">
                    {group === "team" ? "TEAM PROJECTS" : "OTHER PROJECTS"}
                  </div>
                )}
                {items.map((p) => (
                  <button
                    key={p.id}
                    disabled={busy}
                    className={
                      "project-link " + (projectId === p.id ? "active" : "")
                    }
                    onClick={() => run(() => chooseProject(p.id))}
                  >
                    {p.name}
                    <span>
                      {group === "mine"
                        ? p.shared_team
                          ? "Shared with " + p.shared_team
                          : "Open workspace ↗"
                        : p.owner_email}
                    </span>
                  </button>
                ))}
              </div>
            );
          })}
          <button className="quiet" onClick={() => create(true)}>
            Try the sample model
          </button>
          <div className="sidebar-foot">
            Plans → evidence → editable model.
            <br />
            Human judgment stays in the loop.
          </div>
          {session?.user.role === "admin" && (
            <>
              <label>
                Pilot role
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value)}
                >
                  <option value="customer">Customer</option>
                  <option value="reviewer">Estimator</option>
                </select>
              </label>
              <button
                className="quiet"
                onClick={async () => {
                  const email = await prompt(
                    "Email to allow into the pilot (any email provider)",
                  );
                  if (email)
                    run(async () => {
                      await api("invitations", "POST", {
                        email,
                        role: inviteRole,
                      });
                      setNotice(
                        "Pilot access granted. Share the application URL; they can sign in using Google or an email verification code.",
                      );
                    });
                }}
              >
                Grant pilot access
              </button>
            </>
          )}
        </aside>
        <main>
          {error && (
            <div className="alert" role="alert">
              {error}
              <button onClick={() => setError("")} aria-label="Dismiss error">
                ×
              </button>
            </div>
          )}
          {notice && (
            <div className="notice" role="status">
              {notice}
              {uploadProgress !== null && (
                <progress
                  aria-label="PDF upload"
                  max="100"
                  value={uploadProgress || undefined}
                />
              )}
            </div>
          )}
          {!projectId ? (
            <section className="welcome">
              <div className="eyebrow">AI-POWERED STRUCTURAL FRAMING</div>
              <h1>
                Your plans.
                <br />
                Precision in view.
              </h1>
              <p>
                Bring your drawings into one workspace. Review source sheets,
                refine your framing model, and explore a preliminary estimate.
                Every correction stays with your project.
              </p>
              <div className="actions">
                <button className="primary" onClick={() => create()}>
                  Create a project ↗
                </button>
                <button onClick={() => create(true)}>Explore the editor</button>
              </div>
              <div className="welcome-grid">
                <article>
                  <b>01 / Upload</b>
                  <p>Your plan set, stored privately.</p>
                </article>
                <article>
                  <b>02 / Interpret</b>
                  <p>Selected sheets become a traceable draft.</p>
                </article>
                <article>
                  <b>03 / Review & estimate</b>
                  <p>
                    Review the framing and adjust sample pricing before sharing.
                  </p>
                </article>
              </div>
            </section>
          ) : (
            <>
              <section className="project-heading">
                <div>
                  <div className="eyebrow">PROJECT WORKSPACE</div>
                  <h1>{detail?.project.name || "Loading…"}</h1>
                  <p>
                    {detail?.project.shared_team
                      ? detail.project.shared_team + " · "
                      : ""}
                    {detail?.project.owner_email} ·{" "}
                    {readOnly ? "View only" : "Editable review model"}
                  </p>
                </div>
                {readOnly ? (
                  <p className="team-readonly">
                    View only · Ask the owner for edit access.
                  </p>
                ) : (
                  <div className="actions">
                    <label
                      className={"button primary " + (busy ? "disabled" : "")}
                    >
                      Upload PDF
                      <input
                        type="file"
                        accept="application/pdf,.pdf"
                        hidden
                        disabled={busy}
                        onChange={(e) => {
                          if (e.target.files?.[0]) upload(e.target.files[0]);
                          e.target.value = "";
                        }}
                      />
                    </label>
                    <ModelExport model={model} framing={framing} disabled={busy || !detail} />
                    <button disabled={busy} onClick={() => save()}>
                      {dirty ? "Save changes" : "Save revision"}
                    </button>
                  </div>
                )}
              </section>
              {detail && !readOnly && uploadProgress === null && (
                <ImportProgress
                  jobs={detail.jobs}
                  plans={detail.plans}
                  offline={offline}
                  checkedAt={checkedAt}
                  pending={pending}
                  protectedView={
                    protectedView ||
                    (pending !== latestId
                      ? "A newer revision is also available."
                      : "")
                  }
                  loadingFailed={loadingFailed}
                  busy={busy}
                  openDraft={() =>
                    pending && run(() => switchRevision(pending))
                  }
                  onRetry={refresh}
                  onSheets={(id) => {
                    setTab("sheets");
                    requestAnimationFrame(() =>
                      document
                        .getElementById("plan-" + id)
                        ?.scrollIntoView({ block: "start" }),
                    );
                  }}
                />
              )}
              <div className="tabs">
                {(
                  [
                    "model",
                    "walkthrough",
                    "sheets",
                    "schedule",
                    "estimate",
                    "review",
                  ] as const
                ).map((t) => (
                  <button
                    key={t}
                    className={tab === t ? "active" : ""}
                    onClick={() => setTab(t)}
                  >
                    {t === "model"
                      ? "3D model"
                      : t === "walkthrough"
                        ? "Walkthrough"
                        : t === "sheets"
                          ? "Source sheets"
                          : t === "schedule"
                            ? "Opening schedule"
                            : t === "estimate"
                              ? "Estimate"
                              : canReview
                                ? `Review (${unresolved.length})`
                                : readOnly
                                  ? "Questions"
                                  : `Questions (${toAnswer})`}
                  </button>
                ))}
                <span>
                  {dirty
                    ? "● Unsaved changes"
                    : viewedRevision
                      ? "Saved revision"
                      : "No model yet"}
                </span>
              </div>
              {tab === "estimate" && (
                <EstimatePanel
                  model={model}
                  revision={viewedRevision}
                  readOnly={readOnly}
                  dirty={dirty}
                  onSettings={(estimate) => change({ ...model, estimate })}
                />
              )}
              {tab === "walkthrough" && (
                <Walkthrough
                  key={
                    projectId + (viewedRevision ?? "draft") + String(readOnly)
                  }
                  readOnly={readOnly}
                  model={model}
                  onChange={change}
                  onExit={() => setTab("model")}
                  onUndo={undo}
                  onRedo={redo}
                  canUndo={!!past.length}
                  canRedo={!!future.length}
                />
              )}
              {tab === "model" && readOnly && (
                <>
                  <div className="toolbar">
                    <div className="toolgroup">
                      <button
                        className={framing ? "active" : ""}
                        onClick={() => setFraming(true)}
                      >
                        Framing view
                      </button>
                      <button
                        className={!framing ? "active" : ""}
                        onClick={() => setFraming(false)}
                      >
                        Building shell
                      </button>
                    </div>
                    <button onClick={() => setTop(!top)}>
                      {top ? "Perspective" : "Top view"}
                    </button>
                    <label>
                      <input
                        type="checkbox"
                        checked={roofVisible}
                        onChange={(e) => setRoofVisible(e.target.checked)}
                      />{" "}
                      Roofs
                    </label>
                    <select
                      aria-label="Visible floor"
                      value={levelId}
                      onChange={(e) => setLevelId(e.target.value)}
                    >
                      <option value="">All floors</option>
                      {model.levels.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {viewedRevision ? (
                    <div className="viewport">
                      <Viewer
                        model={model}
                        selected={null}
                        mode={mode}
                        levelId={levelId}
                        roofVisible={roofVisible}
                        framing={framing}
                        spacing={spacing}
                        top={top}
                        trussSelection={trussSelection}
                        onSelect={() => {}}
                        onChange={() => {}}
                        onError={setError}
                        onAdd={() => {}}
                        onEditMember={() => {}}
                      />
                      <div className="viewport-caption">
                        Drag to orbit · Scroll to zoom
                      </div>
                    </div>
                  ) : (
                    <p>No saved model yet.</p>
                  )}
                </>
              )}
              {tab === "model" && !readOnly && (
                <>
                  <p className="fineprint">
                    {canReview ? (
                      <>
                        Automatically modeled · {reviewSummary.actions.length}{" "}
                        review groups · {reviewSummary.assumptions.length}{" "}
                        shared assumptions.{" "}
                        <button onClick={() => setTab("review")}>
                          View model completeness
                        </button>
                      </>
                    ) : (
                      <button onClick={() => setTab("review")}>
                        Questions for you ({toAnswer})
                      </button>
                    )}
                  </p>
                  <div className="framing-controls">
                    <div
                      className="toolgroup"
                      role="group"
                      aria-label="Model display"
                    >
                      <button
                        className={framing ? "active" : ""}
                        aria-pressed={framing}
                        onClick={() => setFraming(true)}
                      >
                        Framing view
                      </button>
                      <button
                        className={!framing ? "active" : ""}
                        aria-pressed={!framing}
                        onClick={() => setFraming(false)}
                      >
                        Building shell
                      </button>
                    </div>
                    {framing && (
                      <ConcreteSlabOption
                        settings={settings}
                        onSettings={(estimate) =>
                          change({ ...model, estimate })
                        }
                      />
                    )}
                    {framing && (
                      <label>
                        Room truss selection{" "}
                        <select
                          aria-label="Truss selection"
                          value={trussSelection}
                          onChange={(e) =>
                            setTrussSelection(
                              e.target.value as "member" | "assembly",
                            )
                          }
                        >
                          <option value="member">Individual member</option>
                          <option value="assembly">Whole truss</option>
                        </select>
                      </label>
                    )}
                    {framing && (
                      <label>
                        Floor / roof spacing{" "}
                        <select
                          aria-label="Floor and roof framing spacing"
                          value={spacing}
                          onChange={(e) => setSpacing(Number(e.target.value))}
                        >
                          <option value={406.4}>16 in. on center</option>
                          <option value={609.6}>24 in. on center</option>
                        </select>
                      </label>
                    )}
                  </div>
                  {framing && (
                    <div className="framing-note">
                      {settings.concreteSlab && (
                        <p>
                          <strong>Concrete slab</strong> replaces the lowest
                          floor’s joists and trusses in the model and estimate.
                          Ceiling and upper-floor framing stay in place.
                        </p>
                      )}
                      <strong>Illustrative framing</strong> · Upper floors and
                      roofs show open-web trusses outside reviewed room layouts.
                      Use <strong>＋ truss</strong> to add one editable
                      assembly. Check spans and supports before using preview
                      quantities. Bracing and truss materials are unpriced.
                      <details>
                        <summary>Framing assumptions and editing</summary>
                        Wall studs and opening cripple studs use a maximum
                        spacing of 16 inches. L and T junctions use separate
                        butt-jointed panels with aligned connection studs.
                        Opening cripple studs start at the center below a
                        four-piece box header. Horizontal bracing runs through
                        studs at 4-foot increments from the bottom-track
                        centerline. Openings and horizontal members interrupt
                        it. Member sizes and spacing are illustrative. Selecting
                        a stud, track or header saves the wall layout as
                        individual components. Spacing and opening changes then
                        stop regenerating it. Automatic trusses select their
                        floor or roof. Save your changes before leaving.
                      </details>
                      <div className="frame-legend">
                        <span>● Studs</span>
                        <span>● Tracks / joists</span>
                        <span>● Headers / openings</span>
                        <span>● Trusses</span>
                      </div>
                    </div>
                  )}
                  {framing && (
                    <PanelConnections
                      model={model}
                      onChange={change}
                      onSelect={setSelected}
                    />
                  )}
                  {framing &&
                    model.framingAssemblies?.some((a) => !a.bracingVersion) && (
                      <button
                        onClick={() => {
                          try {
                            change(addBracingToCustomWalls(model));
                          } catch (e) {
                            setError(
                              e instanceof Error
                                ? e.message
                                : "Unable to add bracing.",
                            );
                          }
                        }}
                      >
                        Add bracing to older custom walls
                      </button>
                    )}
                  {framing && (
                    <TrussPanel
                      model={model}
                      onChange={change}
                      selected={selected}
                      onSelect={setSelected}
                      onError={setError}
                    />
                  )}
                  <div className="toolbar">
                    <div className="toolgroup">
                      {(["translate", "rotate", "scale"] as const).map(
                        (m, i) => (
                          <button
                            key={m}
                            className={mode === m ? "active" : ""}
                            onClick={() => setMode(m)}
                          >
                            {["Move", "Rotate", "Resize"][i]}
                          </button>
                        ),
                      )}
                    </div>
                    <button onClick={undo} disabled={!past.length}>
                      ↶ Undo
                    </button>
                    <button onClick={redo} disabled={!future.length}>
                      ↷ Redo
                    </button>
                    <button onClick={() => setTop(!top)}>
                      {top ? "Perspective" : "Top view"}
                    </button>
                    <label>
                      <input
                        type="checkbox"
                        checked={roofVisible}
                        onChange={(e) => setRoofVisible(e.target.checked)}
                      />{" "}
                      Roofs
                    </label>
                    <select
                      aria-label="Visible floor"
                      value={levelId}
                      onChange={(e) => setLevelId(e.target.value)}
                    >
                      <option value="">All floors</option>
                      {model.levels.map((l) => (
                        <option value={l.id} key={l.id}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="editor">
                    <aside className="palette">
                      <div className="section-label">ADD TO MODEL</div>
                      <p>Drag onto the model, or click to add.</p>
                      {[
                        "floor",
                        "wall",
                        "door",
                        "window",
                        "roof",
                        "stud",
                        "track",
                        "header",
                        "truss",
                        "joist",
                      ].map((kind) => (
                        <button
                          key={kind}
                          draggable
                          onDragStart={(e) =>
                            e.dataTransfer.setData(
                              "application/fraaime-component",
                              kind,
                            )
                          }
                          onClick={() => add(kind)}
                        >
                          ＋ {kind}
                        </button>
                      ))}
                      <div className="fineprint">
                        Framing components are manual placeholders, not
                        engineered assemblies.
                      </div>
                    </aside>
                    <div className="viewport">
                      <Viewer
                        model={model}
                        selected={selected}
                        mode={mode}
                        levelId={levelId}
                        roofVisible={roofVisible}
                        framing={framing}
                        spacing={spacing}
                        top={top}
                        trussSelection={trussSelection}
                        onSelect={setSelected}
                        onChange={change}
                        onError={setError}
                        onAdd={add}
                        onEditMember={(wallId, index) => {
                          try {
                            const result = editWallMember(
                              model,
                              wallId,
                              index,
                              spacing,
                            );
                            change(result.model);
                            setSelected(result.id);
                          } catch (e) {
                            setError(
                              e instanceof Error
                                ? e.message
                                : "Unable to edit member",
                            );
                          }
                        }}
                      />
                      <div className="viewport-caption">
                        {feature
                          ? feature.label + " · review only"
                          : skylight
                            ? skylight.match
                              ? skylight.label
                              : skylight.label +
                                " · " +
                                skylight.tags.join(" / ")
                            : "Select an element, then drag its handles. W move · E rotate · R resize"}
                      </div>
                    </div>
                    <aside className="inspector">
                      <div className="section-label">
                        {element || selectedTruss || skylight || feature
                          ? "SELECTED ELEMENT"
                          : "MODEL INSPECTOR"}
                      </div>
                      {feature ? (
                        <>
                          <h3>{feature.label}</h3>
                          <select
                            aria-label="Inspect roof feature"
                            value={feature.id}
                            onChange={(e) => selectElement(e.target.value)}
                          >
                            {featureOptions}
                          </select>
                          {feature.solid ? (
                            <RoofSolidInspector
                              model={model}
                              feature={feature}
                              spacing={spacing}
                              readOnly={readOnly}
                              onChange={change}
                            />
                          ) : (
                            <p>
                              {feature.location
                                ? feature.kind === "drain"
                                  ? "Likely roof drain. The marker shows the symbol’s approximate location. Verify the opening size and routing."
                                  : "The marker shows the overhang callout. Check the roof edge against the wall below."
                                : feature.kind === "chimney"
                                  ? "Verify the chimney footprint and flue location on the plan before creating a roof opening."
                                  : feature.kind === "parapet"
                                    ? "Check which roof edges carry this parapet. Confirm the height and extent before modeling."
                                    : "Drawing evidence only. Verify the location and extent before modeling."}
                            </p>
                          )}
                          <p className="fineprint">
                            Review only. Framing and pricing are unchanged.
                          </p>
                          {!feature.solid && feature.evidence.length > 1 && (
                            <p>
                              {feature.evidence.length} drawing references.
                              Repeated views may show the same feature.
                            </p>
                          )}
                          {feature.evidence.map((e, i) => (
                            <button
                              key={i}
                              className="evidence"
                              onClick={() =>
                                setSource({ ...e, tag: feature.label })
                              }
                            >
                              View {e.sheet || "drawing"} · page {e.page}
                              {feature.evidence.length > 1 && (
                                <small>
                                  {feature.solid
                                    ? e.note
                                    : "Reference " + (i + 1)}
                                </small>
                              )}
                            </button>
                          ))}
                          <div className="actions">
                            <button onClick={() => setSelected(null)}>
                              Deselect
                            </button>
                          </div>
                        </>
                      ) : skylight && skylight.size ? (
                        <>
                          <h3>{skylight.label}</h3>
                          <select
                            aria-label="Inspect skylight"
                            value={skylight.id}
                            onChange={(e) => selectElement(e.target.value)}
                          >
                            {skylightOptions()}
                          </select>
                          <p>
                            <strong>Modeled opening</strong>
                            <br />
                            {formatFeet(skylight.size.width)} ×{" "}
                            {formatFeet(skylight.size.depth)}
                          </p>
                          {skylight.match ? (
                            <button
                              className="evidence"
                              onClick={() =>
                                setSource({
                                  ...skylight.match!.evidence,
                                  tag: skylight.match!.tag,
                                })
                              }
                            >
                              View tag on{" "}
                              {skylight.match.evidence.sheet || "roof plan"} ·
                              page {skylight.match.evidence.page}
                              <small>
                                Matched by location and scheduled dimensions
                              </small>
                            </button>
                          ) : (
                            <>
                              <p>
                                <strong>Schedule matches by size</strong>
                                <br />
                                {skylight.tags.join(" / ") ||
                                  "Untagged skylight"}
                              </p>
                              <p className="fineprint">
                                {matching
                                  ? "Checking the roof plan…"
                                  : "Tag unconfirmed. Check the roof plan before choosing a schedule entry."}
                              </p>
                            </>
                          )}
                          <p className="fineprint">
                            The opening moves with its roof. Perimeter framing
                            is illustrative and excluded from pricing.
                          </p>
                          <p>{skylight.roof.label}</p>
                          <div className="actions">
                            <button
                              onClick={() => setSelected(skylight.roof.id)}
                            >
                              Select roof
                            </button>
                            <button onClick={() => setSelected(null)}>
                              Deselect
                            </button>
                          </div>
                        </>
                      ) : selectedTruss && selected ? (
                        <TrussSelection
                          model={model}
                          selected={selected}
                          onChange={change}
                          onSelect={setSelected}
                        />
                      ) : !element ? (
                        <>
                          <h3>Make it your own.</h3>
                          <p>
                            Select a wall, opening, floor, or component to edit
                            its dimensions and placement.
                          </p>
                          {skylights.length > 0 && (
                            <p>
                              {matching
                                ? "Checking the roof plan…"
                                : linkedCount +
                                  " of " +
                                  skylights.length +
                                  " skylight tags matched to the roof plan."}{" "}
                              Select a teal opening to inspect it.
                            </p>
                          )}
                          {features.length > 0 && (
                            <div
                              className="roof-review"
                              role="group"
                              aria-label="Review roof features"
                            >
                              <strong>Roof features to review</strong>
                              {(
                                [
                                  "drain",
                                  "overhang",
                                  "chimney",
                                  "parapet",
                                ] as const
                              ).map((kind) => {
                                const items = features.filter(
                                  (f) => f.kind === kind,
                                );
                                if (!items.length) return null;
                                const drawingOnly = items.every(
                                  (item) => !item.location,
                                );
                                const count = drawingOnly
                                  ? items.reduce(
                                      (n, item) => n + item.evidence.length,
                                      0,
                                    )
                                  : items.length;
                                const title = {
                                  drain: "Possible drains",
                                  overhang: "Overhangs",
                                  chimney: "Chimney",
                                  parapet: drawingOnly
                                    ? "Parapet"
                                    : "Parapet runs",
                                }[kind];
                                return (
                                  <button
                                    key={kind}
                                    onClick={() => selectElement(items[0].id)}
                                  >
                                    <i
                                      className={
                                        drawingOnly ? "reference" : kind
                                      }
                                      aria-hidden="true"
                                    />
                                    {title}
                                    <span>
                                      {count}
                                      {drawingOnly
                                        ? count === 1
                                          ? " note"
                                          : " notes"
                                        : ""}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                          <div className="stats">
                            <b>{model.walls.length}</b> walls{" "}
                            <b>{model.openings.length}</b> openings
                          </div>
                          {model.detailProvenance && (
                            <p className="fineprint">
                              {
                                model.walls.filter((w) => w.role === "interior")
                                  .length
                              }{" "}
                              interior partitions · {model.roofs.length} roof
                              surfaces. Traced geometry needs review; inspect
                              roof assumptions in the review list.
                            </p>
                          )}
                          <select
                            aria-label="Select model element"
                            value=""
                            onChange={(e) => selectElement(e.target.value)}
                          >
                            <option value="">Choose an element…</option>
                            {features.length > 0 && (
                              <optgroup label="Roof features to review">
                                {featureOptions}
                              </optgroup>
                            )}
                            {skylights.length > 0 && (
                              <optgroup label="Skylights">
                                {skylightOptions()}
                              </optgroup>
                            )}
                            {[
                              ...model.levels,
                              ...model.walls,
                              ...model.openings,
                              ...model.components,
                              ...model.roofs,
                            ].map((e) => (
                              <option key={e.id} value={e.id}>
                                {e.label}
                              </option>
                            ))}
                          </select>
                        </>
                      ) : (
                        <>
                          {"vertices" in element &&
                            skylights.some((o) => o.roof.id === element.id) && (
                              <label className="field">
                                Skylights
                                <select
                                  aria-label="Skylights"
                                  value=""
                                  onChange={(e) =>
                                    selectElement(e.target.value)
                                  }
                                >
                                  <option value="">Inspect a skylight…</option>
                                  {skylightOptions(element.id)}
                                </select>
                              </label>
                            )}
                          {"approximation" in element &&
                          element.approximation ? (
                            <p className="fineprint">
                              Roof assumptions: {element.approximation}
                            </p>
                          ) : null}
                          <label className="field">
                            Name
                            <input
                              value={element.label}
                              onChange={(e) => patch({ label: e.target.value })}
                            />
                          </label>
                          {wall && (
                            <>
                              <PartitionFit
                                key={wall.id}
                                model={model}
                                wall={wall}
                                onChange={change}
                              />
                              {field("Length", length(wall), (n) =>
                                change(
                                  transformElement(model, wall.id, {
                                    dx: 0,
                                    dy: 0,
                                    dz: 0,
                                    rotation: 0,
                                    sx: n / length(wall),
                                    sy: 1,
                                    sz: 1,
                                  }),
                                ),
                              )}
                              {field("Height", wall.height, (n) =>
                                patch({ height: n }),
                              )}
                              {field("Thickness", wall.thickness, (n) =>
                                patch({ thickness: n }),
                              )}
                              <label className="field">
                                Stud-web depth for panel connections · inches
                                <input
                                  type="number"
                                  min={10 / 25.4}
                                  max={2000 / 25.4}
                                  step="0.125"
                                  value={
                                    Math.round(
                                      ((wall.framingWebDepthMm ??
                                        wall.thickness) /
                                        25.4) *
                                        1000,
                                    ) / 1000
                                  }
                                  onChange={(e) => {
                                    const mm = Number(e.target.value) * 25.4;
                                    if (
                                      e.target.value &&
                                      mm >= 10 &&
                                      mm <= 2000
                                    )
                                      patch({ framingWebDepthMm: mm });
                                  }}
                                />
                              </label>
                              {!wall.framingWebDepthMm ? (
                                <p className="fineprint">
                                  Uses the current modeled wall thickness. Enter
                                  a value above to override it for this wall.
                                </p>
                              ) : (
                                <button
                                  onClick={() =>
                                    patch({ framingWebDepthMm: undefined })
                                  }
                                >
                                  Use modeled wall thickness
                                </button>
                              )}
                              <label className="field">
                                Orientation · degrees
                                <input
                                  type="number"
                                  value={Math.round(
                                    (Math.atan2(
                                      wall.end[1] - wall.start[1],
                                      wall.end[0] - wall.start[0],
                                    ) *
                                      180) /
                                      Math.PI,
                                  )}
                                  onChange={(e) =>
                                    change(
                                      transformElement(model, wall.id, {
                                        dx: 0,
                                        dy: 0,
                                        dz: 0,
                                        rotation:
                                          (Number(e.target.value) * Math.PI) /
                                            180 -
                                          Math.atan2(
                                            wall.end[1] - wall.start[1],
                                            wall.end[0] - wall.start[0],
                                          ),
                                        sx: 1,
                                        sy: 1,
                                        sz: 1,
                                      }),
                                    )
                                  }
                                />
                              </label>
                            </>
                          )}
                          {opening && (
                            <>
                              <label className="field">
                                Schedule tag
                                <input
                                  value={opening.tag}
                                  onChange={(e) =>
                                    patch({ tag: e.target.value })
                                  }
                                />
                              </label>
                              <label className="field">
                                Attached wall
                                <select
                                  value={opening.wallId ?? ""}
                                  onChange={(e) =>
                                    patch({
                                      wallId: e.target.value || null,
                                      levelId:
                                        model.walls.find(
                                          (w) => w.id === e.target.value,
                                        )?.levelId ?? null,
                                    })
                                  }
                                >
                                  <option value="">Unplaced</option>
                                  {model.walls.map((w) => (
                                    <option key={w.id} value={w.id}>
                                      {w.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <label className="field">
                                Opening dimension basis
                                <select
                                  value={opening.dimensionBasis ?? "unknown"}
                                  onChange={(e) =>
                                    patch({ dimensionBasis: e.target.value })
                                  }
                                >
                                  <option value="unknown">
                                    Unknown basis — use modeled size
                                  </option>
                                  <option value="unit">
                                    Door/window unit size — no added allowance
                                  </option>
                                  <option value="rough-opening">
                                    Confirmed rough-opening size
                                  </option>
                                </select>
                              </label>
                              <p className="fineprint">
                                Door/window unit sizes are used as provisional
                                framing openings without added clearance. Select
                                confirmed only when the plans explicitly provide
                                rough-opening dimensions.
                              </p>
                              {field("Offset from start", opening.offset, (n) =>
                                patch({ offset: n }),
                              )}
                              {field("Width", opening.width, (n) =>
                                patch({ width: n }),
                              )}
                              {field("Height", opening.height, (n) =>
                                patch({ height: n }),
                              )}
                              {field("Sill", opening.sill, (n) =>
                                patch({ sill: n }),
                              )}
                            </>
                          )}
                          {component && (
                            <>
                              {!framingAssembly &&
                                isSlabFraming(
                                  component,
                                  concreteSlabLevels(model),
                                ) && (
                                  <p className="fineprint">
                                    This component is saved but excluded from
                                    the model view and estimate while it sits at
                                    or below the slab.
                                  </p>
                                )}
                              {component.kind === "truss" && (
                                <p className="fineprint">
                                  Manual open-web truss. Length sets the span.
                                  Elevation is measured from this floor to the
                                  bottom of the truss. Check supports before
                                  use.
                                </p>
                              )}
                              {field("Position X", component.center[0], (n) =>
                                patch({ center: [n, component.center[1]] }),
                              )}
                              {field("Position Z", component.center[1], (n) =>
                                patch({ center: [component.center[0], n] }),
                              )}
                              {field("Length", component.length, (n) =>
                                patch({ length: n }),
                              )}
                              {field("Height", component.height, (n) =>
                                patch({ height: n }),
                              )}
                              {field("Depth", component.depth, (n) =>
                                patch({ depth: n }),
                              )}
                              {field("Elevation", component.elevation, (n) =>
                                patch({ elevation: n }),
                              )}
                              <label className="field">
                                Orientation · degrees
                                <input
                                  type="number"
                                  value={
                                    Math.round(component.rotation * 100) / 100
                                  }
                                  onChange={(e) =>
                                    patch({ rotation: Number(e.target.value) })
                                  }
                                />
                              </label>
                            </>
                          )}
                          {framingAssembly && (
                            <div className="framing-note">
                              <strong>Custom wall framing</strong>
                              <br />
                              Each member is saved independently. Moving or
                              resizing the wall carries its members with it.
                              Changing openings requires manual adjustment or a
                              reset.
                              <button
                                onClick={async () => {
                                  if (
                                    await confirm(
                                      "Reset this wall’s framing? This removes its custom members and rebuilds the preview at the current spacing. You can undo this action.",
                                    )
                                  ) {
                                    change(
                                      resetWallFraming(
                                        model,
                                        framingAssembly.wallId,
                                      ),
                                    );
                                    setSelected(framingAssembly.wallId);
                                  }
                                }}
                              >
                                Reset wall framing
                              </button>
                            </div>
                          )}
                          {level && (
                            <>
                              {field("Elevation", level.elevation, (n) =>
                                patch({ elevation: n }),
                              )}
                              {field("Story height", level.height, (n) =>
                                patch({ height: n }),
                              )}
                              <button
                                onClick={async () => {
                                  const value = await prompt(
                                    "Floor outline: array of [x,z] coordinates in millimeters",
                                    JSON.stringify(level.outline),
                                  );
                                  if (value)
                                    try {
                                      patch({ outline: JSON.parse(value) });
                                    } catch {
                                      setError("Invalid outline JSON");
                                    }
                                }}
                              >
                                Edit outline
                              </button>
                              <button
                                onClick={async () => {
                                  const value = await prompt(
                                    "Voids: array of outline arrays in millimeters",
                                    JSON.stringify(level.voids),
                                  );
                                  if (value)
                                    try {
                                      patch({ voids: JSON.parse(value) });
                                    } catch {
                                      setError("Invalid void JSON");
                                    }
                                }}
                              >
                                Edit floor voids
                              </button>
                            </>
                          )}
                          <div className="actions">
                            <button
                              onClick={async () => {
                                const next = structuredClone(model),
                                  newId = crypto.randomUUID();
                                for (const key of [
                                  "walls",
                                  "openings",
                                  "components",
                                  "roofs",
                                ] as const) {
                                  const e = next[key].find(
                                    (e) => e.id === selected,
                                  );
                                  if (e)
                                    (next[key] as unknown[]).push({
                                      ...e,
                                      ...("vertices" in e
                                        ? { skylightMatches: undefined }
                                        : {}),
                                      id: newId,
                                      label: e.label + " copy",
                                    });
                                }
                                change(next);
                                setSelected(newId);
                              }}
                              disabled={!!level}
                            >
                              Duplicate
                            </button>
                            <button
                              className="danger"
                              onClick={async () => {
                                change(removeElement(model, element.id));
                                setSelected(null);
                              }}
                            >
                              Remove
                            </button>
                          </div>
                          <div className="section-label">SOURCE EVIDENCE</div>
                          {element.evidence.length ? (
                            element.evidence.map((e, i) => (
                              <button
                                className="evidence"
                                key={i}
                                onClick={() =>
                                  setSource({
                                    planId: e.planId,
                                    page: e.page,
                                    region: e.region,
                                  })
                                }
                              >
                                {e.sheet || "Source sheet"} · page {e.page}
                                <small>{e.note}</small>
                              </button>
                            ))
                          ) : (
                            <p className="fineprint">
                              Manually added or illustrative geometry. No
                              drawing evidence attached.
                            </p>
                          )}
                        </>
                      )}
                    </aside>
                  </div>
                  <div className="model-footer">
                    <span>
                      {model.levels.length} floors · {model.walls.length} walls
                      · {model.openings.length} openings
                      {model.detailProvenance &&
                        ` · ${model.roofs.length} roof surfaces`}
                    </span>
                    <button
                      onClick={() =>
                        run(async () => {
                          const blob = new Blob(
                            [
                              JSON.stringify(
                                currentModelSnapshot(model),
                                null,
                                2,
                              ),
                            ],
                            { type: "application/json" },
                          );
                          const url = URL.createObjectURL(blob),
                            a = document.createElement("a");
                          a.href = url;
                          a.download = "fraaime-model.json";
                          a.click();
                          setTimeout(() => URL.revokeObjectURL(url), 1000);
                        })
                      }
                    >
                      Export model JSON ↓
                    </button>
                    <label className="button">
                      Import JSON
                      <input
                        hidden
                        type="file"
                        accept=".json"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (file)
                            try {
                              change(
                                ModelSchema.parse(
                                  JSON.parse(await file.text()),
                                ),
                              );
                            } catch {
                              setError(
                                "This file is not a valid Fraaime model.",
                              );
                            }
                          e.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                </>
              )}
              {tab === "sheets" && readOnly && (
                <section className="panel">
                  <h2>Source sheets</h2>
                  {!detail?.plans.length && <p>No PDF uploaded yet.</p>}
                  {detail?.plans.map((p) => (
                    <p key={p.id}>
                      <a
                        target="_blank"
                        rel="noreferrer"
                        href={`/api/plans/${p.id}/source`}
                      >
                        {p.filename} ↗
                      </a>
                    </p>
                  ))}
                </section>
              )}
              {tab === "sheets" && !readOnly && (
                <section className="panel">
                  <h2>Source sheets & processing</h2>
                  <p>
                    {session?.shellFusion
                      ? "Floor plans, reflected ceiling plans, elevations, sections, roof plans, and opening schedules are selected automatically. Up to 24 sheets feed four budgeted stages: shell, walls/roofs, door/window placement, and separate room candidates. Review supporting drawings before processing."
                      : "Choose the drawings needed for the shell and schedules."}{" "}
                    Processing continues when this page is closed.
                  </p>
                  {!detail?.plans.length && <p>No PDF uploaded yet.</p>}
                  {detail?.plans.map((plan) => (
                    <article
                      className="plan"
                      key={plan.id}
                      id={"plan-" + plan.id}
                    >
                      <div className="plan-title">
                        <h3>{plan.filename}</h3>
                        <a
                          href={`/api/plans/${plan.id}/source`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Open PDF ↗
                        </a>
                      </div>
                      <PlanProcessing
                        jobs={detail.jobs}
                        planId={plan.id}
                        busy={busy}
                        indexing={plan.manifest?.indexingComplete === false}
                        onRun={(job) =>
                          run(async () => {
                            await api(`jobs/${job.id}/run`, "POST", {
                              pages: selections[plan.id] ?? job.pages,
                            });
                            await showProgress();
                          })
                        }
                        onNew={async (job) => {
                          if (
                            await confirm(
                              "Start a separate extraction? Completed or uncertain API calls may be charged again.",
                            )
                          )
                            run(async () => {
                              await api(`jobs/${job.id}/new`, "POST", {
                                pages: selections[plan.id] ?? job.pages,
                              });
                              await showProgress();
                            });
                        }}
                        onCancel={(job) =>
                          run(async () => {
                            await api(`jobs/${job.id}/cancel`, "POST", {});
                            await showProgress();
                          })
                        }
                      />
                      {viewedRevision && (
                        <div className="actions">
                          <button
                            disabled={
                              busy ||
                              dirty ||
                              !model.levels.length ||
                              detail.jobs.some(
                                (j) =>
                                  j.plan_id === plan.id &&
                                  ["preparing", "extracting"].includes(j.state),
                              )
                            }
                            onClick={() =>
                              run(async () => {
                                await api(`plans/${plan.id}/rooms`, "POST", {
                                  revisionId: viewedRevision,
                                  pages: selections[plan.id] ?? [],
                                });

                                await showProgress();
                              })
                            }
                          >
                            Extract rooms on saved model
                          </button>
                          <span className="fineprint">
                            {dirty ? "Save your edits first. " : ""}Uses the
                            selected sheets and Sol; this is a billable
                            room-only pass.
                          </span>
                        </div>
                      )}
                      {!detail.jobs.some((j) => j.plan_id === plan.id) && (
                        <button
                          onClick={() =>
                            run(async () => {
                              await api(
                                `plans/${plan.id}/complete`,
                                "POST",
                                {},
                              );
                              await refresh();
                            })
                          }
                        >
                          Index sheets
                        </button>
                      )}
                      {plan.manifest && (
                        <>
                          <p className="fineprint">
                            {plan.manifest.pageCount} sheets ·{" "}
                            {selections[plan.id]?.length ?? 0} selected. Floor
                            plans, ceiling plans, sections, elevations, roof
                            plans, and schedules are selected automatically for
                            new uploads. You can adjust the selection before
                            processing. Confirm sheet selection and scales
                            during review.{" "}
                            {session?.shellFusion
                              ? "Select 2–24 sheets. Existing drafts stay saved when you create a new one."
                              : "Maximum 30 pages per extraction run."}
                          </p>
                          <section
                            className="sheet-review"
                            aria-label="Unclassified drawing review"
                          >
                            <h3>Optional additional drawings</h3>
                            <p>
                              {(optionalByPlan[plan.id] ?? []).length}{" "}
                              unclassified pages are not selected. You can
                              process the suggested sheets now. To add more
                              evidence, view a drawing and select its checkbox.
                              Unreadable titles do not prevent selected drawings
                              from reaching the AI.
                            </p>
                            <label>
                              <input
                                type="checkbox"
                                checked={optionalOnly[plan.id] ?? false}
                                onChange={(e) =>
                                  setOptionalOnly((prev) => ({
                                    ...prev,
                                    [plan.id]: e.target.checked,
                                  }))
                                }
                              />{" "}
                              Show unselected unclassified pages
                            </label>
                          </section>
                          {selectionWarnings(
                            plan.manifest,
                            selections[plan.id] ?? [],
                          ).map((message) => (
                            <p className="error-text" key={message}>
                              {message}
                            </p>
                          ))}
                          <p className="fineprint">
                            Reopening this project loads the newest model. Use
                            Model revisions to compare drafts and saved edits.
                          </p>
                          {plan.manifest.sheets.some(needsTitleOcr) &&
                            detail.jobs.some((j) => j.plan_id === plan.id) && (
                              <button
                                className="quiet"
                                disabled={
                                  busy ||
                                  detail.jobs.some(
                                    (j) =>
                                      j.plan_id === plan.id &&
                                      ["preparing", "extracting"].includes(
                                        j.state,
                                      ),
                                  )
                                }
                                onClick={() =>
                                  run(async () => {
                                    const job = detail.jobs.find(
                                      (j) => j.plan_id === plan.id,
                                    )!;
                                    await api(
                                      `jobs/${job.id}/index`,
                                      "POST",
                                      {},
                                    );
                                    setPageSelections((prev) => {
                                      const next = { ...prev };
                                      delete next[plan.id];
                                      return next;
                                    });
                                    setNotice(
                                      "Reading drawing titles with OCR. Suggestions will update when indexing finishes; saved models are unchanged.",
                                    );
                                    await refresh();
                                  })
                                }
                              >
                                Read unreadable titles (OCR)
                              </button>
                            )}
                          {plan.manifest.indexingComplete === false && (
                            <p className="fineprint">
                              Reading sheet titles. Suggestions update as OCR
                              completes; wait for indexing to finish before
                              processing.
                            </p>
                          )}
                          <button
                            className="quiet"
                            disabled={plan.manifest.indexingComplete === false}
                            onClick={() =>
                              setPageSelections((prev) => ({
                                ...prev,
                                [plan.id]: suggestedPlanPages(
                                  plan.manifest,
                                  session?.shellFusion ? MAX_SHELL_PAGES : 30,
                                ),
                              }))
                            }
                          >
                            Use suggested sheets
                          </button>
                          {plan.manifest.sheets.filter((sheet) =>
                            SHELL_SHEET_KINDS.some(
                              (kind) => kind === sheetKind(sheet),
                            ),
                          ).length >
                            (session?.shellFusion ? MAX_SHELL_PAGES : 30) && (
                            <p className="fineprint">
                              This PDF has more relevant sheets than fit in one
                              run. The suggestion keeps all detected floor plans
                              and required architectural sheets/schedules.
                              Choose a smaller coherent package explicitly; no
                              primary sheets are silently dropped. Optional
                              supporting sheets may be omitted.
                            </p>
                          )}
                          {session?.shellFusion &&
                            (selections[plan.id]?.length ?? 0) >
                              MAX_SHELL_PAGES && (
                              <p className="error-text">
                                More than {MAX_SHELL_PAGES} sheets are selected.
                                Split the project into a coherent set before
                                processing.
                              </p>
                            )}
                          {!plan.manifest.sheets.some(
                            (sheet) => sheetKind(sheet) === "floor-plan",
                          ) && (
                            <p className="fineprint">
                              No floor plans were detected automatically. Select
                              the relevant sheets below; OCR may still be
                              running, or titles may need manual review.
                            </p>
                          )}
                          <div className="sheet-grid">
                            {plan.manifest.sheets
                              .filter(
                                (s) =>
                                  !optionalOnly[plan.id] ||
                                  (optionalByPlan[plan.id] ?? []).some(
                                    (p) => p.page === s.page,
                                  ),
                              )
                              .map((s) => (
                                <div className="sheet" key={s.page}>
                                  <label>
                                    <input
                                      type="checkbox"
                                      disabled={
                                        busy ||
                                        plan.manifest?.indexingComplete ===
                                          false
                                      }
                                      checked={(
                                        selections[plan.id] ?? []
                                      ).includes(s.page)}
                                      onChange={(e) => {
                                        const checked = e.target.checked;
                                        setPageSelections((prev) => ({
                                          ...prev,
                                          [plan.id]: checked
                                            ? [
                                                ...new Set([
                                                  ...(prev[plan.id] ??
                                                    selections[plan.id] ??
                                                    []),
                                                  s.page,
                                                ]),
                                              ]
                                            : (
                                                prev[plan.id] ??
                                                selections[plan.id] ??
                                                []
                                              ).filter((p) => p !== s.page),
                                        }));
                                        if (isUnclassifiedSheet(s))
                                          run(async () => {
                                            await api(
                                              `plans/${plan.id}/review`,
                                              "POST",
                                              {
                                                page: s.page,
                                                decision: checked
                                                  ? "include"
                                                  : "exclude",
                                                reason: checked
                                                  ? "Included for model evidence"
                                                  : "Deselected from model evidence",
                                              },
                                            );
                                            await refresh();
                                          });
                                      }}
                                    />
                                    <b>{s.sheet || `Page ${s.page}`}</b>
                                  </label>
                                  <span>
                                    {sheetKind(s)} {s.scanned ? "· scan" : ""}{" "}
                                    {s.ocr
                                      ? `· OCR ${s.ocr.status === "complete" ? "read" : s.ocr.status}`
                                      : ""}
                                  </span>
                                  {s.ocr?.status === "complete" && (
                                    <span className="fineprint">
                                      OCR title:{" "}
                                      {s.ocr.lines
                                        .slice(0, 3)
                                        .map((line) => line.text)
                                        .join(" · ")}
                                    </span>
                                  )}
                                  {s.ocr?.error && (
                                    <span className="error-text">
                                      {s.ocr.status === "unreadable"
                                        ? "No drawing title was recognized. Select this page if it belongs in the model."
                                        : s.ocr.error}
                                    </span>
                                  )}
                                  {s.review?.decision === "exclude" && (
                                    <span className="fineprint">
                                      Not selected · {s.review.reason}
                                    </span>
                                  )}
                                  {isUnclassifiedSheet(s) &&
                                    !(selections[plan.id] ?? []).includes(
                                      s.page,
                                    ) &&
                                    s.review?.decision !== "exclude" && (
                                      <span className="fineprint">
                                        Not selected by default · optional
                                      </span>
                                    )}
                                  <button
                                    onClick={() =>
                                      setSource({
                                        planId: plan.id,
                                        page: s.page,
                                      })
                                    }
                                  >
                                    View page {s.page} ↗
                                  </button>
                                </div>
                              ))}
                          </div>
                        </>
                      )}
                    </article>
                  ))}
                </section>
              )}
              {tab === "schedule" && (
                <section className="panel">
                  <h2>Opening schedule</h2>
                  <p>
                    Dimensions reflect this model revision. Check source
                    evidence before relying on them.
                  </p>
                  {!!reviewSummary.coverage.rows.length && (
                    <>
                      <h3>Source schedule rows</h3>
                      <p>
                        Quantities are from the schedule. They do not create
                        placed openings. Unknown values need review.
                      </p>
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>Tag</th>
                              <th>Kind / tag meaning</th>
                              <th>Scope</th>
                              <th>Quantity</th>
                              <th>Width × height</th>
                              <th>Source</th>
                            </tr>
                          </thead>
                          <tbody>
                            {reviewSummary.coverage.rows.map((o) => (
                              <tr key={o.id}>
                                <td>
                                  {o.tag}{" "}
                                  {reviewSummary.coverage.placements.restored.includes(
                                    o,
                                  ) && "· Recovered, verify"}
                                </td>
                                <td>
                                  {o.kind} / {o.tagRole}
                                </td>
                                <td>
                                  {reviewSummary.coverage.scopes.get(o.id)}
                                </td>
                                <td>{o.quantity ?? "Unknown"}</td>
                                <td>
                                  {o.width === null
                                    ? "Unknown"
                                    : formatFeet(o.width)}{" "}
                                  ×{" "}
                                  {o.height === null
                                    ? "Unknown"
                                    : formatFeet(o.height)}
                                </td>
                                <td>
                                  {o.evidence.map((e, i) => (
                                    <button
                                      key={i}
                                      onClick={() =>
                                        setSource({
                                          planId: e.planId,
                                          page: e.page,
                                          region: e.region,
                                        })
                                      }
                                    >
                                      {e.sheet || `Page ${e.page}`}
                                    </button>
                                  ))}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                  <h3>Individual model openings</h3>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Tag</th>
                          <th>Type</th>
                          <th>Width × height</th>
                          <th>Placement</th>
                          <th>Source</th>
                        </tr>
                      </thead>
                      <tbody>
                        {model.openings.map((o) => (
                          <tr key={o.id}>
                            <td>
                              {readOnly ? (
                                o.tag
                              ) : (
                                <button
                                  onClick={async () => {
                                    setSelected(o.id);
                                    setTab("model");
                                  }}
                                >
                                  {o.tag}
                                </button>
                              )}
                            </td>
                            <td>{o.kind}</td>
                            <td>
                              {formatFeet(o.width)} × {formatFeet(o.height)}
                            </td>
                            <td>{o.wallId ? "Placed" : "Needs placement"}</td>
                            <td>
                              {o.evidence.map((e, i) => (
                                <button
                                  key={i}
                                  onClick={() =>
                                    setSource({
                                      planId: e.planId,
                                      page: e.page,
                                      region: e.region,
                                    })
                                  }
                                >
                                  {e.sheet || `Page ${e.page}`}
                                </button>
                              ))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
              {tab === "review" && (
                <section className="panel">
                  <h2>Project review</h2>
                  {canReview && (
                    <>
                      <button
                        onClick={() =>
                          document
                            .getElementById("customer-questions")
                            ?.scrollIntoView()
                        }
                      >
                        Customer questions · {pendingQuestions.length} open ·{" "}
                        {pendingQuestions.length - toAnswer} answered
                      </button>
                      <ModelFindings
                        key={projectId + (viewedRevision ?? "draft")}
                        onSource={(e) =>
                          setSource({
                            planId: e.planId,
                            page: e.page,
                            region: e.region,
                          })
                        }
                        model={model}
                        review={reviewSummary}
                        onChange={change}
                        onError={setError}
                        onSchedule={() => setTab("schedule")}
                        onReopen={(index) => {
                          const next = structuredClone(model);
                          const issue = next.issues[index];
                          if (issue) {
                            issue.resolved = false;
                            issue.resolution = "";
                            change(next);
                          }
                        }}
                        onInspect={(id) => {
                          setFraming(true);
                          setSelected(id);
                          setTab("model");
                        }}
                        onResolve={(key, ids, reason) => {
                          change(recordReview(model, key, ids, reason));
                        }}
                      />
                      <h3>
                        Drawing scales ·{" "}
                        {model.calibrations.filter((c) => !c.confirmed).length}{" "}
                        to verify
                      </h3>
                      {!model.calibrations.length && (
                        <p className="fineprint">
                          No extracted calibrations. Manually added and imported
                          demo geometry remain illustrative.
                        </p>
                      )}
                      {model.calibrations.map((c, i) => (
                        <div className="issue" key={i}>
                          <b>Page {c.page}</b>
                          <p>
                            {c.dimensionText} · {c.mmPerPoint ?? "Unknown"} mm /
                            PDF point
                          </p>
                          <label>
                            <input
                              type="checkbox"
                              checked={c.confirmed}
                              onChange={(e) => {
                                const next = structuredClone(model);
                                next.calibrations[i].confirmed =
                                  e.target.checked;
                                change(next);
                              }}
                            />{" "}
                            I checked this drawing scale against a dimension
                          </label>
                        </div>
                      ))}
                      {!!reviewSummary.observations.length && (
                        <details>
                          <summary>
                            Source drawings for{" "}
                            {reviewSummary.observations.length} withheld
                            elements
                          </summary>
                          <p>
                            These observations are retained but are not drawn.
                            Check their source before adding or correcting model
                            geometry.
                          </p>
                          {reviewSummary.observations.map((o, index) => (
                            <details className="issue" key={`${o.id}-${index}`}>
                              <summary>
                                {o.label || o.id} · {o.kind}
                              </summary>
                              <p>{o.reason}</p>
                              {o.evidence.map((e, i) => (
                                <button
                                  key={i}
                                  onClick={() =>
                                    setSource({
                                      planId: e.planId,
                                      page: e.page,
                                      region: e.region,
                                    })
                                  }
                                >
                                  View {e.sheet || `page ${e.page}`}
                                </button>
                              ))}
                            </details>
                          ))}
                        </details>
                      )}
                      <button
                        className="primary"
                        disabled={
                          busy ||
                          hasErrors ||
                          unresolved.length > 0 ||
                          model.calibrations.some((c) => !c.confirmed) ||
                          pendingQuestions.length > 0
                        }
                        onClick={() => save(true)}
                      >
                        Save as reviewed
                      </button>
                    </>
                  )}
                  <div id="customer-questions">
                    <CustomerQuestions
                      readOnly={readOnly}
                      questions={questions}
                      canReview={canReview}
                      busy={busy || (dirty && canReview)}
                      revision={viewedRevision}
                      onAction={questionAction}
                    />
                    {canReview && (!viewedRevision || dirty) && (
                      <p>
                        Save changes before posting a question about this
                        revision.
                      </p>
                    )}
                  </div>
                </section>
              )}
              <section className="revision-bar">
                <label>
                  Model revisions{" "}
                  <select
                    value={viewedRevision ?? ""}
                    disabled={busy}
                    onChange={(e) => {
                      const id = e.target.value;
                      if (id) run(() => switchRevision(id));
                    }}
                  >
                    <option value="">Choose revision…</option>
                    {detail?.revisions.map((r, i) => (
                      <option key={r.id} value={r.id}>
                        {r.kind.startsWith("ai") ? "AI draft" : "Saved edit"} ·{" "}
                        {new Date(r.created_at).toLocaleString()}
                        {r.kind === "ai_partial" ? " · partial" : ""}
                        {i === 0 ? " · latest" : ""}
                        {r.reviewed ? " · reviewed" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                {detail?.canManage && (
                  <>
                    <label>
                      Project role
                      <select
                        value={memberRole}
                        onChange={(e) => setMemberRole(e.target.value)}
                      >
                        <option value="customer">Customer</option>
                        <option value="reviewer">Estimator</option>
                      </select>
                    </label>
                    <button
                      onClick={() =>
                        run(async () => {
                          const email = await prompt(
                            "Grant edit access to this project for a pilot email",
                          );
                          if (email) {
                            await api(`projects/${projectId}/members`, "POST", {
                              email,
                              role: memberRole,
                            });
                            await refresh();
                            setNotice("Project edit access granted.");
                          }
                        })
                      }
                    >
                      Manage access
                    </button>
                    <button
                      className="danger"
                      onClick={async () => {
                        if (
                          await confirm(
                            "Delete this project, source PDFs, and saved models?",
                          )
                        )
                          run(async () => {
                            await api("projects/" + projectId, "DELETE");
                            currentProject.current = "";
                            requests.current++;
                            editorVersion.current++;
                            setProjectId("");
                            setDetail(null);
                            setDirty(false);
                            await loadProjects();
                          });
                      }}
                    >
                      Delete project
                    </button>
                  </>
                )}
              </section>
            </>
          )}
        </main>
      </div>
      {source && (
        <div
          className="modal"
          role="dialog"
          aria-modal="true"
          aria-label="Source sheet"
        >
          <div className="modal-head">
            <b>Source evidence · page {source.page}</b>
            <a
              target="_blank"
              rel="noreferrer"
              href={`/api/plans/${source.planId}/source#page=${source.page}`}
            >
              Open full PDF ↗
            </a>
            <button onClick={() => setSource(null)}>Close ×</button>
          </div>
          <div className="source-image">
            <img
              src={`/api/plans/${source.planId}/page?page=${source.page}`}
              alt={`Source drawing page ${source.page}`}
            />
            {source.region && (
              <div
                className={source.tag ? "region tag-region" : "region"}
                style={{
                  left: source.region[0] * 100 + "%",
                  top: source.region[1] * 100 + "%",
                  width: (source.region[2] - source.region[0]) * 100 + "%",
                  height: (source.region[3] - source.region[1]) * 100 + "%",
                }}
              >
                {source.tag && <strong>{source.tag}</strong>}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
