import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  DiffPanelFileRequest,
  DiffPanelSelection,
  FileWorkbenchContext,
} from "./diff-panel-types";
import type { PiDesktopApi } from "../../../contracts/ipc";
import type {
  AvailableReview,
  ReviewCoverage,
  ReviewFileEntry,
  ReviewFileResult,
  ReviewIssue,
  ReviewResult,
  ReviewScope,
} from "../../../contracts/review";
import {
  isWorkingReviewScope,
  reviewHunkActions,
  reviewStageActions,
} from "../../../contracts/review";
import { InlineDiff } from "../../ui/diff-inline";
import {
  CheckIcon,
  ChevronDownIcon,
  CommentIcon,
  FileIcon,
  MoreIcon,
  PullRequestIcon,
  RefreshIcon,
  RestoreIcon,
  SidePanelIcon,
} from "../../ui/icons";
import { LoadingSkeleton } from "../../ui/loading-skeleton";
import { extensionToLanguage } from "../../ui/syntax-highlight";
import { formatPathForDisplay, ReviewFileTree, reviewTreeOrder } from "./review-file-tree";
import { ReviewMenu } from "./review-menu";
import { PrReviewDialog } from "./pr-review-dialog";

interface DiffPanelProps {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly api: PiDesktopApi;
  readonly sessionStatus: string | undefined;
  readonly fileRequest?: DiffPanelFileRequest | null;
  readonly contexts: readonly FileWorkbenchContext[];
  readonly selection: DiffPanelSelection;
  readonly onSelectionChange: (selection: DiffPanelSelection) => void;
  readonly onOpenFile: (file: {
    readonly workspaceId: string;
    readonly path: string;
  }) => void | Promise<void>;
  /** Add review comments to the session composer. */
  readonly onAddToChat?: (text: string) => void;
}

export function DiffPanel({
  workspaceId,
  sessionId,
  api,
  sessionStatus,
  fileRequest,
  contexts,
  selection,
  onSelectionChange,
  onOpenFile,
  onAddToChat,
}: DiffPanelProps) {
  const scopeKey = JSON.stringify(selection.scope);
  const requestedScope = useMemo(() => selection.scope, [scopeKey]);
  // Session deltas replace state.workspaces, so the contexts array is new even
  // when its checkouts are unchanged. Keep the last array for refresh and key
  // the dependency by checkout id; a loading loop must not follow every delta.
  const contextsRef = useRef(contexts);
  contextsRef.current = contexts;
  const contextIds = contexts.map((context) => context.workspace.id).join("\n");
  const queryKey = JSON.stringify([
    workspaceId,
    sessionId,
    selection.workspaceId,
    selection.allCheckouts === true,
    scopeKey,
  ]);
  const activeQueryKey = useRef(queryKey);
  activeQueryKey.current = queryKey;
  const [loaded, setLoaded] = useState<{
    readonly queryKey: string;
    readonly result: ReviewResult;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [fileResult, setFileResult] = useState<ReviewFileResult | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [actionIssue, setActionIssue] = useState<ReviewIssue | null>(null);
  const [busyFiles, setBusyFiles] = useState<ReadonlySet<string>>(new Set());
  const [wholeBusy, setWholeBusy] = useState(false);
  const [aggregatedGroups, setAggregatedGroups] = useState<{
    readonly queryKey: string;
    readonly groups: readonly {
      readonly context: FileWorkbenchContext;
      readonly result: ReviewResult;
    }[];
  } | null>(null);
  const [baseDraft, setBaseDraft] = useState(
    selection.scope.kind === "branch" ? (selection.scope.baseRef ?? "") : "",
  );
  const requestNonce = useRef(0);
  // A focus that arrives while other work is running is kept and re-read once that work ends.
  const quietPending = useRef(false);
  const fileNonce = useRef(0);
  const [treeVisible, setTreeVisible] = useReviewTreeVisible();
  const [prOpen, setPrOpen] = useState(false);
  const selectedCheckout = contexts.find(
    (context) => context.workspace.id === selection.workspaceId,
  );
  const checkoutAvailable = selectedCheckout !== undefined;
  // The aggregated view groups every checkout's working changes per repository.
  const aggregated = selection.allCheckouts === true && isWorkingReviewScope(requestedScope);
  const result = loaded?.queryKey === queryKey ? loaded.result : null;
  const aggregatedLoaded =
    aggregated && aggregatedGroups?.queryKey === queryKey ? aggregatedGroups : null;
  const aggregatedFiles = aggregatedLoaded
    ? aggregatedLoaded.groups.flatMap((group) =>
        group.result.state === "available" ? group.result.files : [],
      )
    : [];
  const selectedCheckoutForAggregation = useMemo(() => {
    if (!aggregatedLoaded) return null;
    for (const path of [selection.selectedPath]) {
      if (!path) continue;
      const group = aggregatedLoaded.groups.find(
        (entry) =>
          entry.result.state === "available" &&
          entry.result.files.some((file) => file.path === path),
      );
      if (group?.result.state === "available") {
        const file = group.result.files.find((entry) => entry.path === path);
        if (file) return { group, file };
      }
    }
    for (const group of aggregatedLoaded.groups) {
      if (group.result.state !== "available" || !group.result.files.length) continue;
      const first = reviewTreeOrder(group.result.files)[0];
      const file = group.result.files.find((entry) => entry.path === first);
      if (file) return { group, file };
    }
    return null;
  }, [aggregatedLoaded, selection.selectedPath]);
  const review = aggregated
    ? selectedCheckoutForAggregation?.group.result.state === "available"
      ? selectedCheckoutForAggregation.group.result
      : null
    : result?.state === "available"
      ? result
      : null;
  const reviewRef = useRef(review);
  reviewRef.current = review;
  // Without a chosen file in this comparison (none yet, or it was staged away or reverted),
  // the diff shows the first file in the tree, as Codex does, without saving that default.
  // A quiet refresh holds whichever file was on screen so new files don't take its place.
  const [heldPath, setHeldPath] = useState<{ readonly queryKey: string; readonly path: string }>();
  const shownFallback = heldPath?.queryKey === queryKey ? heldPath.path : null;
  useEffect(() => setHeldPath(undefined), [selection.selectedPath]);
  const selectedFile = useMemo(() => {
    if (aggregated) return selectedCheckoutForAggregation?.file;
    return review ? pickReviewFile(review, [selection.selectedPath, shownFallback]) : undefined;
  }, [aggregated, review, selectedCheckoutForAggregation, selection.selectedPath, shownFallback]);
  const stale = actionIssue?.state === "stale" || fileResult?.state === "stale";
  // Line comments are per session and survive switching review files or panels.
  const [comments, setComments] = useState<Record<string, Record<string, string>>>({});
  const [commentTarget, setCommentTarget] = useState<string | null>(null);
  const commentsStorageKey = `pi-gui.review-comments:${workspaceId}:${sessionId}`;
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(commentsStorageKey);
      setComments(raw ? (JSON.parse(raw) as Record<string, Record<string, string>>) : {});
    } catch {
      setComments({});
    }
    setCommentTarget(null);
  }, [commentsStorageKey]);
  useEffect(() => {
    try {
      sessionStorage.setItem(commentsStorageKey, JSON.stringify(comments));
    } catch {
      // Storage may be unavailable; the comments remain in memory.
    }
  }, [comments, commentsStorageKey]);
  useEffect(() => setCommentTarget(null), [selectedFile?.id]);
  const fileComments = useMemo(
    () => (selectedFile ? (comments[selectedFile.id] ?? {}) : {}),
    [comments, selectedFile],
  );
  const saveComment = useCallback(
    (key: string, note: string) => {
      const fileId = selectedFile?.id;
      if (!fileId || !note) {
        setCommentTarget(null);
        return;
      }
      setComments((current) => ({
        ...current,
        [fileId]: { ...(current[fileId] ?? {}), [key]: note },
      }));
      setCommentTarget(null);
    },
    [selectedFile?.id],
  );
  const deleteComment = useCallback(
    (key: string) => {
      const fileId = selectedFile?.id;
      if (!fileId) return;
      setComments((current) => {
        const next = { ...current };
        const file = { ...(next[fileId] ?? {}) };
        delete file[key];
        if (Object.keys(file).length) next[fileId] = file;
        else delete next[fileId];
        return next;
      });
    },
    [selectedFile?.id],
  );
  const sendComments = useCallback(() => {
    if (!selectedFile || !onAddToChat) return;
    const entries = Object.entries(fileComments);
    if (!entries.length) return;
    const lines = entries.map(([key, note]) => {
      const [type, lineNumber, ...content] = key.split(":");
      const where = lineNumber && lineNumber !== "x" ? `:${lineNumber}` : "";
      return `- ${selectedFile.path}${where} (${type}) "${content.join(":").slice(0, 160)}" — ${note}`;
    });
    onAddToChat(`Review comments:\n${lines.join("\n")}`);
  }, [fileComments, onAddToChat, selectedFile]);

  useEffect(() => {
    setBaseDraft(requestedScope.kind === "branch" ? (requestedScope.baseRef ?? "") : "");
  }, [requestedScope]);

  const refresh = useCallback(() => {
    const nonce = ++requestNonce.current;
    setHeldPath(undefined);
    quietPending.current = false;
    fileNonce.current += 1;
    setLoading(true);
    setFileResult(null);
    setFileLoading(false);
    setActionIssue(null);
    setBusyFiles(new Set());
    if (!checkoutAvailable && !aggregated) {
      setLoaded({
        queryKey,
        result: {
          state: "unavailable",
          code: "checkout-unavailable",
          message: "The selected checkout is unavailable.",
        },
      });
      setLoading(false);
      return;
    }
    if (aggregated) {
      setAggregatedGroups(null);
      if (!contextsRef.current.length) {
        setLoaded({
          queryKey,
          result: {
            state: "unavailable",
            code: "checkout-unavailable",
            message: "No checkout is available for this task.",
          },
        });
        setLoading(false);
        return;
      }
      void Promise.all(
        contextsRef.current.map(async (context) => ({
          context,
          result: await api
            .getReview({
              target: { workspaceId, sessionId },
              checkoutId: context.workspace.id,
              scope: requestedScope,
            })
            .catch(
              (error: unknown) =>
                ({
                  state: "failed",
                  code: "review-read-failed",
                  message: errorMessage(error),
                }) as ReviewIssue,
            ),
        })),
      )
        .then((groups) => {
          if (requestNonce.current !== nonce || activeQueryKey.current !== queryKey) return;
          setAggregatedGroups({ queryKey, groups });
          setLoading(false);
        })
        .catch((error: unknown) => {
          if (requestNonce.current !== nonce || activeQueryKey.current !== queryKey) return;
          setAggregatedGroups({
            queryKey,
            groups: contextsRef.current.map((context) => ({
              context,
              result: { state: "failed", code: "review-read-failed", message: errorMessage(error) },
            })),
          });
          setLoading(false);
        });
      return;
    }
    void api
      .getReview({
        target: { workspaceId, sessionId },
        checkoutId: selection.workspaceId,
        scope: requestedScope,
      })
      .then(
        (next) => {
          if (requestNonce.current !== nonce || activeQueryKey.current !== queryKey) return;
          setLoaded({ queryKey, result: next });
          setLoading(false);
        },
        (error: unknown) => {
          if (requestNonce.current !== nonce || activeQueryKey.current !== queryKey) return;
          setLoaded({
            queryKey,
            result: { state: "failed", code: "review-read-failed", message: errorMessage(error) },
          });
          setLoading(false);
        },
      );
  }, [
    aggregated,
    api,
    checkoutAvailable,
    contextIds,
    queryKey,
    requestedScope,
    selection.workspaceId,
    sessionId,
    workspaceId,
  ]);

  useEffect(() => {
    refresh();
    return () => {
      requestNonce.current += 1;
      fileNonce.current += 1;
    };
  }, [refresh]);

  const previousRunStatus = useRef(sessionStatus);
  useEffect(() => {
    const previous = previousRunStatus.current;
    previousRunStatus.current = sessionStatus;
    if (
      previous === "running" &&
      sessionStatus !== "running" &&
      (isWorkingReviewScope(requestedScope) ||
        (requestedScope.kind === "turn" && !requestedScope.checkpointId))
    )
      refresh();
  }, [refresh, requestedScope, sessionStatus]);

  // A quiet refresh swaps in the new comparison and the shown file's diff together, so the
  // panel never blanks. It stands aside while a load or a file action is in flight.
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const busyRef = useRef(busyFiles);
  busyRef.current = busyFiles;
  const selectedPathRef = useRef(selection.selectedPath);
  selectedPathRef.current = selection.selectedPath;
  const shownPathRef = useRef(selectedFile?.path);
  shownPathRef.current = selectedFile?.path;
  const fileRequestNonceRef = useRef(fileRequest?.nonce);
  fileRequestNonceRef.current = fileRequest?.nonce;
  const prefetchedFileKey = useRef<string | null>(null);
  const quietInFlight = useRef(false);
  const actionCount = useRef(0);
  const refreshQuietlyRef = useRef<() => void>(() => undefined);
  const refreshQuietly = useCallback(() => {
    // The aggregated view has no per-file prefetch; a full reload is the quiet path.
    if (aggregated) {
      refresh();
      return;
    }
    if (!checkoutAvailable) return;
    if (quietInFlight.current || loadingRef.current || busyRef.current.size > 0) {
      quietPending.current = true;
      return;
    }
    quietPending.current = false;
    // The request nonce is left alone so actions against the comparison on screen still land.
    const requestAtStart = requestNonce.current;
    const actionsAtStart = actionCount.current;
    // A load, scope change or file action (such as a reviewed mark) that started meanwhile may
    // be newer than this read.
    const current = () =>
      requestNonce.current === requestAtStart &&
      activeQueryKey.current === queryKey &&
      actionCount.current === actionsAtStart;
    quietInFlight.current = true;
    void (async () => {
      const next = await api.getReview({
        target: { workspaceId, sessionId },
        checkoutId: selection.workspaceId,
        scope: requestedScope,
      });
      const shown =
        next.state === "available"
          ? pickReviewFile(next, [selectedPathRef.current, shownPathRef.current])
          : undefined;
      const file =
        next.state === "available" && shown
          ? await api.getReviewFile({ reviewId: next.reviewId, fileId: shown.id })
          : null;
      if (!current()) {
        if (activeQueryKey.current === queryKey) quietPending.current = true;
        return;
      }
      fileNonce.current += 1;
      prefetchedFileKey.current =
        next.state === "available" && shown
          ? fileKey(next.reviewId, shown.id, fileRequestNonceRef.current)
          : null;
      setLoaded({ queryKey, result: next });
      if (shown && shown.path !== selectedPathRef.current)
        setHeldPath({ queryKey, path: shown.path });
      setFileResult(file);
      setFileLoading(false);
      setActionIssue((issue) =>
        file?.state === "stale" ? file : issue?.state === "stale" ? null : issue,
      );
    })()
      .catch(() => {
        // The comparison on screen stays; the Refresh button reports errors.
      })
      .finally(() => {
        quietInFlight.current = false;
        if (quietPending.current) refreshQuietlyRef.current();
      });
  }, [
    aggregated,
    api,
    checkoutAvailable,
    queryKey,
    refresh,
    requestedScope,
    selection.workspaceId,
    sessionId,
    workspaceId,
  ]);
  refreshQuietlyRef.current = refreshQuietly;
  useEffect(() => {
    if (!loading && busyFiles.size === 0 && quietPending.current) refreshQuietly();
  }, [busyFiles, loading, refreshQuietly]);
  // The repository may have changed in another editor or terminal while pi-gui was in the
  // background. The integrated terminal shares this side panel, so returning to Review reloads it.
  const refreshOnFocus = isWorkingReviewScope(requestedScope) || requestedScope.kind === "branch";
  useEffect(() => {
    if (refreshOnFocus) return api.onWindowFocused(refreshQuietly);
  }, [api, refreshOnFocus, refreshQuietly]);

  useEffect(() => {
    const key =
      review && selectedFile ? fileKey(review.reviewId, selectedFile.id, fileRequest?.nonce) : null;
    const prefetched = key !== null && key === prefetchedFileKey.current;
    prefetchedFileKey.current = null;
    if (prefetched && !loading) return;
    const nonce = ++fileNonce.current;
    setFileResult(null);
    setFileLoading(false);
    if (!review || !selectedFile || loading) return;
    setFileLoading(true);
    void api.getReviewFile({ reviewId: review.reviewId, fileId: selectedFile.id }).then(
      (next) => {
        if (fileNonce.current !== nonce || activeQueryKey.current !== queryKey) return;
        setFileResult(next);
        if (next.state === "stale") setActionIssue(next);
        setFileLoading(false);
      },
      (error: unknown) => {
        if (fileNonce.current !== nonce || activeQueryKey.current !== queryKey) return;
        setFileResult({
          state: "failed",
          code: "review-file-read-failed",
          message: errorMessage(error),
        });
        setFileLoading(false);
      },
    );
    return () => {
      fileNonce.current += 1;
    };
  }, [api, loading, queryKey, review?.reviewId, selectedFile?.id, fileRequest?.nonce]);

  const setBusy = (fileId: string, busy: boolean) => {
    if (busy) actionCount.current += 1;
    setBusyFiles((previous) => {
      const next = new Set(previous);
      if (busy) next.add(fileId);
      else next.delete(fileId);
      return next;
    });
  };
  const stillShowing = (comparison: AvailableReview, nonce: number) =>
    requestNonce.current === nonce &&
    activeQueryKey.current === queryKey &&
    reviewRef.current?.reviewId === comparison.reviewId;

  const markReviewed = (comparison: AvailableReview, file: ReviewFileEntry) => {
    const nonce = requestNonce.current;
    setBusy(file.id, true);
    void api
      .setReviewFileReviewed({
        reviewId: comparison.reviewId,
        fileId: file.id,
        reviewed: !file.reviewed,
      })
      .then(
        (next) => {
          if (!stillShowing(comparison, nonce)) return;
          if (next.state !== "available") {
            setActionIssue(next);
            return;
          }
          setLoaded((current) =>
            current?.result.state === "available" && current.result.reviewId === next.reviewId
              ? {
                  ...current,
                  result: {
                    ...current.result,
                    files: current.result.files.map((entry) =>
                      entry.id === next.fileId ? { ...entry, reviewed: next.reviewed } : entry,
                    ),
                  },
                }
              : current,
          );
        },
        (error: unknown) => {
          if (stillShowing(comparison, nonce))
            setActionIssue({
              state: "failed",
              code: "review-mark-failed",
              message: errorMessage(error),
            });
        },
      )
      .finally(() => {
        if (stillShowing(comparison, nonce)) setBusy(file.id, false);
      });
  };

  const stageFile = (
    comparison: AvailableReview,
    file: ReviewFileEntry,
    action: "stage" | "unstage",
  ) => {
    const nonce = requestNonce.current;
    setBusy(file.id, true);
    void api
      .changeReviewFileStage({ reviewId: comparison.reviewId, fileId: file.id, action })
      .then(
        (next) => {
          if (!stillShowing(comparison, nonce)) return;
          if (next.state === "applied") refresh();
          else setActionIssue(next);
        },
        (error: unknown) => {
          if (stillShowing(comparison, nonce))
            setActionIssue({
              state: "failed",
              code: "review-stage-failed",
              message: errorMessage(error),
            });
        },
      )
      .finally(() => {
        if (stillShowing(comparison, nonce)) setBusy(file.id, false);
      });
  };

  const changeHunk = (
    comparison: AvailableReview,
    file: ReviewFileEntry,
    hunkIndex: number,
    action: "stage" | "unstage" | "revert",
  ) => {
    const nonce = requestNonce.current;
    setBusy(file.id, true);
    void api
      .changeReviewHunk({ reviewId: comparison.reviewId, fileId: file.id, hunkIndex, action })
      .then(
        (next) => {
          if (!stillShowing(comparison, nonce)) return;
          if (next.state === "applied") refresh();
          else setActionIssue(next);
        },
        (error: unknown) => {
          if (stillShowing(comparison, nonce))
            setActionIssue({
              state: "failed",
              code: "review-hunk-failed",
              message: errorMessage(error),
            });
        },
      )
      .finally(() => {
        if (stillShowing(comparison, nonce)) setBusy(file.id, false);
      });
  };

  const revertFile = (comparison: AvailableReview, file: ReviewFileEntry) => {
    const nonce = requestNonce.current;
    setBusy(file.id, true);
    void api
      .revertReviewFile({ reviewId: comparison.reviewId, fileId: file.id })
      .then(
        (next) => {
          if (!stillShowing(comparison, nonce)) return;
          if (next.state === "applied") refresh();
          else setActionIssue(next);
        },
        (error: unknown) => {
          if (stillShowing(comparison, nonce))
            setActionIssue({
              state: "failed",
              code: "review-revert-failed",
              message: errorMessage(error),
            });
        },
      )
      .finally(() => {
        if (stillShowing(comparison, nonce)) setBusy(file.id, false);
      });
  };

  const changeWhole = (comparison: AvailableReview, action: "stage" | "unstage" | "revert") => {
    const nonce = requestNonce.current;
    setWholeBusy(true);
    void api
      .changeReviewWhole({ reviewId: comparison.reviewId, action })
      .then(
        (next) => {
          if (!stillShowing(comparison, nonce)) return;
          if (next.state === "applied") refresh();
          else setActionIssue(next);
        },
        (error: unknown) => {
          if (stillShowing(comparison, nonce))
            setActionIssue({
              state: "failed",
              code: "review-whole-failed",
              message: errorMessage(error),
            });
        },
      )
      .finally(() => {
        if (stillShowing(comparison, nonce)) setWholeBusy(false);
      });
  };

  const chooseScope = (id: string) => {
    if (id === "selected-turn") return;
    const scope: ReviewScope =
      id === "branch" || id === "turn" || id === "staged" || id === "unstaged"
        ? { kind: id }
        : { kind: "uncommitted" };
    onSelectionChange({
      ...selection,
      selectedPath: null,
      scope,
      // A turn comparison belongs to one checkout; the aggregated view is for working scopes.
      ...(id === "turn" ? { allCheckouts: false } : {}),
    });
  };
  const openCurrentFile = (comparison: AvailableReview, file: ReviewFileEntry) => {
    const nonce = requestNonce.current;
    const reportError = (error: unknown) => {
      if (stillShowing(comparison, nonce))
        setActionIssue({
          state: "failed",
          code: "review-open-file-failed",
          message: errorMessage(error),
        });
    };
    try {
      void Promise.resolve(
        onOpenFile({ workspaceId: comparison.checkoutId, path: file.path }),
      ).catch(reportError);
    } catch (error: unknown) {
      reportError(error);
    }
  };
  const selectedScope =
    requestedScope.kind === "turn" && requestedScope.checkpointId
      ? "selected-turn"
      : requestedScope.kind;
  const totalsFiles = aggregated
    ? aggregatedLoaded
      ? aggregatedFiles
      : null
    : (review?.files ?? null);
  const totals = !loading && totalsFiles ? lineTotals(totalsFiles) : null;
  const displayedFileResult =
    fileResult?.state === "available" &&
    (fileResult.reviewId !== review?.reviewId || fileResult.fileId !== selectedFile?.id)
      ? null
      : fileResult;
  const comparisonDetails =
    review && !loading
      ? [
          review.baseLabel,
          ...(review.headOid ? [`HEAD ${review.headOid.slice(0, 8)}`] : []),
          ...(review.capturedAt ? [`Captured ${formatCaptureTime(review.capturedAt)}`] : []),
        ]
      : [];
  // What the diff viewer's guards read: the single comparison, or the aggregated view's
  // combined file list when at least one checkout loaded.
  const aggregatedAvailable = aggregatedLoaded?.groups.some(
    (group) => group.result.state === "available",
  );
  const viewerResult: ReviewResult | null = aggregated
    ? aggregatedLoaded === null
      ? null
      : aggregatedAvailable
        ? ({
            state: "available",
            reviewId: review?.reviewId ?? "",
            scope: requestedScope,
            checkoutId: selection.workspaceId,
            baseLabel: "",
            headOid: null,
            baseOid: null,
            files: aggregatedFiles,
            coverage: { state: "complete", notes: [] },
          } as const)
        : (aggregatedLoaded.groups.find((group) => group.result.state !== "available")?.result ??
          null)
    : result;

  return (
    <section className="side-panel diff-panel review-panel" aria-label="Review">
      <div className="review-panel__toolbar">
        <ReviewMenu
          label="Review scope"
          value={SCOPE_LABELS[selectedScope]}
          buttonClassName="review-panel__scope"
          buttonContent={<ChevronDownIcon />}
          align="start"
          options={SCOPE_OPTIONS.filter(
            (option) => option.id !== "selected-turn" || selectedScope === "selected-turn",
          ).map((option) => ({ ...option, checked: option.id === selectedScope }))}
          onSelect={chooseScope}
        />
        {totals ? (
          <span className="review-panel__totals" data-testid="review-line-totals">
            <span className="review-panel__added">+{totals.added}</span>
            <span className="review-panel__removed">-{totals.removed}</span>
          </span>
        ) : null}
        {onAddToChat ? (
          <button
            className="button review-panel__pr"
            data-testid="review-pr-open"
            title="Fetch a GitHub pull request and review its diff"
            type="button"
            onClick={() => setPrOpen(true)}
          >
            <PullRequestIcon />
            PR…
          </button>
        ) : null}
        {review && !loading && viewerResult?.state === "available" && totalsFiles?.length ? (
          <span className="review-panel__whole-actions">
            {reviewStageActions(review.scope).includes("stage") ? (
              <button
                className="button review-panel__whole"
                type="button"
                data-testid="review-stage-all"
                title="Stage every file of this comparison"
                disabled={wholeBusy || stale}
                onClick={() => changeWhole(review, "stage")}
              >
                Stage all
              </button>
            ) : null}
            {reviewStageActions(review.scope).includes("unstage") ? (
              <button
                className="button review-panel__whole"
                type="button"
                data-testid="review-unstage-all"
                title="Unstage every file of this comparison"
                disabled={wholeBusy || stale}
                onClick={() => changeWhole(review, "unstage")}
              >
                Unstage all
              </button>
            ) : null}
            {isWorkingReviewScope(review.scope) ? (
              <button
                className="button review-panel__whole"
                type="button"
                data-testid="review-discard-all"
                title="Discard every file's changes in this comparison"
                disabled={wholeBusy || stale}
                onClick={() => changeWhole(review, "revert")}
              >
                Discard all
              </button>
            ) : null}
          </span>
        ) : null}
        <span className="review-panel__toolbar-spacer" />
        <button
          className="icon-button review-panel__tool"
          type="button"
          onClick={refresh}
          aria-label="Refresh"
          title="Refresh comparison"
          disabled={loading}
        >
          <RefreshIcon />
        </button>
        <ReviewMenu
          label="Review options"
          buttonClassName="icon-button review-panel__tool"
          buttonContent={<MoreIcon />}
          align="end"
          details={comparisonDetails}
          options={[
            ...(contexts.length > 1
              ? [{ id: ALL_CHECKOUTS_OPTION, label: "All checkouts", checked: aggregated }]
              : []),
            ...(!selectedCheckout && !aggregated
              ? [{ id: selection.workspaceId, label: "Unavailable checkout", checked: true }]
              : []),
            ...contexts.map((context) => ({
              id: context.workspace.id,
              label: checkoutLabel(context),
              checked: !aggregated && context.workspace.id === selection.workspaceId,
            })),
          ]}
          onSelect={(checkoutId) => {
            if (checkoutId === ALL_CHECKOUTS_OPTION) {
              onSelectionChange({
                ...selection,
                allCheckouts: true,
                selectedPath: null,
                scope: requestedScope.kind === "turn" ? { kind: "uncommitted" } : requestedScope,
              });
              return;
            }
            if (checkoutId === selection.workspaceId && !aggregated) return;
            onSelectionChange({
              workspaceId: checkoutId,
              allCheckouts: false,
              selectedPath: null,
              scope: requestedScope.kind === "turn" ? { kind: "uncommitted" } : requestedScope,
            });
          }}
        />
        <button
          className={`icon-button review-panel__tool${treeVisible ? " review-panel__tool--active" : ""}`}
          type="button"
          onClick={() => setTreeVisible(!treeVisible)}
          aria-label={treeVisible ? "Hide file tree" : "Show file tree"}
          aria-pressed={treeVisible}
          title={treeVisible ? "Hide file tree" : "Show file tree"}
        >
          <SidePanelIcon />
        </button>
      </div>
      {requestedScope.kind === "branch" ? (
        <form
          className="review-panel__base"
          onSubmit={(event) => {
            event.preventDefault();
            const baseRef = baseDraft.trim();
            if (baseRef === (requestedScope.baseRef ?? "")) refresh();
            else
              onSelectionChange({
                ...selection,
                selectedPath: null,
                scope: baseRef ? { kind: "branch", baseRef } : { kind: "branch" },
              });
          }}
        >
          <label htmlFor="review-base-ref">Base</label>
          <input
            id="review-base-ref"
            aria-label="Base branch"
            value={baseDraft}
            onChange={(event) => setBaseDraft(event.target.value)}
            placeholder={
              review?.scope.kind === "branch"
                ? (review.scope.baseRef ?? "Repository default")
                : "Repository default"
            }
          />
          <button type="submit" className="button" disabled={loading}>
            Compare
          </button>
        </form>
      ) : null}
      {actionIssue ? <ReviewIssueBanner issue={actionIssue} onRefresh={refresh} /> : null}
      {review && !loading ? <CoverageNotice coverage={review.coverage} /> : null}
      <div className={`review-panel__body${treeVisible ? "" : " review-panel__body--no-tree"}`}>
        <div className="diff-panel__viewer review-panel__viewer">
          {loading || !viewerResult ? (
            <LoadingSkeleton className="diff-panel__empty" label="Loading comparison…" lines={5} />
          ) : viewerResult.state !== "available" ? (
            <div
              className="diff-panel__empty diff-panel__unavailable"
              data-testid="changed-files-unavailable"
              role="status"
            >
              <p>{viewerResult.message}</p>
              <button className="button" type="button" onClick={refresh}>
                Retry
              </button>
            </div>
          ) : viewerResult.files.length === 0 ? (
            <div className="diff-panel__empty" role="status">
              <CheckIcon />
              {viewerResult.coverage.state === "partial"
                ? "No changes in the captured files."
                : "No changes"}
            </div>
          ) : !selectedFile ? (
            <div className="diff-panel__empty">
              This file is not part of the selected comparison.
            </div>
          ) : (
            <>
              <div className="review-panel__file-header">
                <span
                  className="review-panel__file-path"
                  title={formatPathForDisplay(selectedFile.path)}
                >
                  <PathLabel path={selectedFile.path} />
                </span>
                {selectedFile.lines ? (
                  <span className="review-panel__totals">
                    <span className="review-panel__added">+{selectedFile.lines.added}</span>
                    <span className="review-panel__removed">-{selectedFile.lines.removed}</span>
                  </span>
                ) : null}
                <span className="review-panel__toolbar-spacer" />
                {Object.keys(fileComments).length > 0 ? (
                  <button
                    className="button review-panel__send-comments"
                    type="button"
                    data-testid="review-send-comments"
                    disabled={!onAddToChat}
                    onClick={sendComments}
                  >
                    <CommentIcon />
                    Send {Object.keys(fileComments).length} comment
                    {Object.keys(fileComments).length === 1 ? "" : "s"}
                  </button>
                ) : null}
                {review && isWorkingReviewScope(review.scope) ? (
                  <button
                    className="button review-panel__discard"
                    type="button"
                    data-testid="review-discard-file"
                    title={
                      review.scope.kind === "unstaged"
                        ? "Discard this file's working-tree changes"
                        : "Discard all changes to this file"
                    }
                    disabled={busyFiles.has(selectedFile.id) || wholeBusy || stale}
                    onClick={() => revertFile(review!, selectedFile)}
                  >
                    Discard
                  </button>
                ) : null}
                {selectedFile.status !== "deleted" ? (
                  <button
                    className="icon-button review-panel__open-file"
                    type="button"
                    aria-label="Open in Files"
                    title="Open in Files"
                    onClick={() => review && openCurrentFile(review, selectedFile)}
                  >
                    <FileIcon />
                  </button>
                ) : null}
              </div>
              {selectedFile.previousPath ? (
                <div className="review-panel__rename">
                  Renamed from {formatPathForDisplay(selectedFile.previousPath)}
                </div>
              ) : null}
              <div className="review-panel__patches">
                {fileLoading ? (
                  <LoadingSkeleton className="diff-panel__empty" label="Loading diff…" lines={4} />
                ) : displayedFileResult?.state === "available" ? (
                  <>
                    <CoverageNotice coverage={displayedFileResult.coverage} />
                    {displayedFileResult.summary ? (
                      <p className="review-panel__summary">{displayedFileResult.summary}</p>
                    ) : null}
                    {displayedFileResult.patch ? (
                      <section className="review-panel__patch-section" aria-label="Diff">
                        <InlineDiff
                          diff={displayedFileResult.patch}
                          language={extensionToLanguage(selectedFile.path)}
                          unmodifiedGaps
                          hunkActions={
                            review && isWorkingReviewScope(review.scope)
                              ? reviewHunkActions(review.scope)
                              : []
                          }
                          hunkActionsDisabled={busyFiles.has(selectedFile.id) || wholeBusy || stale}
                          onHunkAction={
                            review
                              ? (hunkIndex, action) =>
                                  changeHunk(review, selectedFile, hunkIndex, action)
                              : undefined
                          }
                          comments={fileComments}
                          commentTarget={commentTarget}
                          onComment={(line) => setCommentTarget(line.key ?? null)}
                          onCommentSave={saveComment}
                          onCommentCancel={() => setCommentTarget(null)}
                          onCommentDelete={deleteComment}
                        />
                      </section>
                    ) : displayedFileResult.summary ? null : (
                      <p className="diff-panel__empty">No text diff is available for this file.</p>
                    )}
                  </>
                ) : displayedFileResult ? (
                  <ReviewIssueBanner issue={displayedFileResult} onRefresh={refresh} />
                ) : (
                  <LoadingSkeleton className="diff-panel__empty" label="Loading diff…" lines={4} />
                )}
              </div>
            </>
          )}
        </div>
        {treeVisible &&
        !loading &&
        (aggregated ? aggregatedLoaded !== null : Boolean(review && review.files.length > 0)) ? (
          aggregated ? (
            <div className="review-panel__groups" data-testid="review-aggregated-groups">
              {(aggregatedLoaded?.groups ?? []).map((group) => {
                const groupResult = group.result;
                const title = (
                  <div className="review-panel__group-title" title={checkoutLabel(group.context)}>
                    {checkoutLabel(group.context)}
                    {groupResult.state === "available" ? ` · ${groupResult.files.length}` : ""}
                  </div>
                );
                return (
                  <div className="review-panel__group" key={group.context.workspace.id}>
                    {title}
                    {groupResult.state === "available" ? (
                      <ReviewFileTree
                        checkoutId={groupResult.checkoutId}
                        files={groupResult.files}
                        selectedPath={selectedFile?.path ?? null}
                        stageActions={reviewStageActions(groupResult.scope)}
                        busyFiles={busyFiles}
                        stale={stale}
                        onSelect={(path) => onSelectionChange({ ...selection, selectedPath: path })}
                        onToggleReviewed={(file) => markReviewed(groupResult, file)}
                        onStage={(file, action) => stageFile(groupResult, file, action)}
                        onRevert={(file) => revertFile(groupResult, file)}
                      />
                    ) : (
                      <ReviewIssueBanner issue={groupResult} onRefresh={refresh} />
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <ReviewFileTree
              checkoutId={review!.checkoutId}
              files={review!.files}
              selectedPath={selectedFile?.path ?? null}
              stageActions={reviewStageActions(review!.scope)}
              busyFiles={busyFiles}
              stale={stale}
              onSelect={(path) => onSelectionChange({ ...selection, selectedPath: path })}
              onToggleReviewed={(file) => markReviewed(review!, file)}
              onStage={(file, action) => stageFile(review!, file, action)}
              onRevert={(file) => revertFile(review!, file)}
            />
          )
        ) : null}
      </div>
      {prOpen && onAddToChat ? (
        <PrReviewDialog api={api} onAddToChat={onAddToChat} onClose={() => setPrOpen(false)} />
      ) : null}
    </section>
  );
}

/** The first preferred path still in the comparison, else the first file in the tree. */
function pickReviewFile(
  review: AvailableReview,
  preferredPaths: readonly (string | null | undefined)[],
): ReviewFileEntry | undefined {
  for (const path of preferredPaths) {
    const file = path ? review.files.find((entry) => entry.path === path) : undefined;
    if (file) return file;
  }
  const first = reviewTreeOrder(review.files)[0];
  return review.files.find((file) => file.path === first);
}

function fileKey(reviewId: string, fileId: string, requestNonce: number | undefined): string {
  return JSON.stringify([reviewId, fileId, requestNonce ?? null]);
}

type ScopeOptionId = "turn" | "selected-turn" | "uncommitted" | "unstaged" | "staged" | "branch";

/** The Review options menu entry that shows every checkout of the task. */
const ALL_CHECKOUTS_OPTION = "__all_checkouts__";

function checkoutLabel(context: FileWorkbenchContext): string {
  return `${context.role === "thread" ? "Current task · " : ""}${
    context.worktree?.branchName ?? context.workspace.branchName ?? context.workspace.name
  }`;
}

const SCOPE_LABELS: Record<ScopeOptionId, string> = {
  turn: "Last Turn",
  "selected-turn": "Selected Turn",
  uncommitted: "Uncommitted",
  unstaged: "Unstaged",
  staged: "Staged",
  branch: "Branch",
};

const SCOPE_OPTIONS: readonly {
  readonly id: ScopeOptionId;
  readonly label: string;
  readonly startsGroup?: boolean;
}[] = [
  { id: "turn", label: SCOPE_LABELS.turn },
  { id: "selected-turn", label: SCOPE_LABELS["selected-turn"] },
  { id: "uncommitted", label: SCOPE_LABELS.uncommitted, startsGroup: true },
  { id: "unstaged", label: SCOPE_LABELS.unstaged },
  { id: "staged", label: SCOPE_LABELS.staged },
  { id: "branch", label: SCOPE_LABELS.branch, startsGroup: true },
];

/** A path with its folder muted, like Codex's file header. */
function PathLabel({ path }: { readonly path: string }) {
  const display = formatPathForDisplay(path);
  if (display !== path) return <>{display}</>;
  const slash = path.lastIndexOf("/");
  return slash < 0 ? (
    <>{path}</>
  ) : (
    <>
      <span className="review-panel__file-dir">{path.slice(0, slash + 1)}</span>
      {path.slice(slash + 1)}
    </>
  );
}

function lineTotals(files: readonly ReviewFileEntry[]) {
  return files.reduce(
    (total, file) => ({
      added: total.added + (file.lines?.added ?? 0),
      removed: total.removed + (file.lines?.removed ?? 0),
    }),
    { added: 0, removed: 0 },
  );
}

function ReviewIssueBanner({
  issue,
  onRefresh,
}: {
  readonly issue: ReviewIssue;
  readonly onRefresh: () => void;
}) {
  return (
    <div
      className="review-panel__issue"
      data-testid={issue.state === "stale" ? "review-stale" : "review-issue"}
      role="status"
    >
      <p>{issue.message}</p>
      <button className="button" type="button" onClick={onRefresh}>
        {issue.state === "stale" ? "Refresh comparison" : "Retry"}
      </button>
    </div>
  );
}

function CoverageNotice({ coverage }: { readonly coverage: ReviewCoverage }) {
  if (coverage.state === "complete" && coverage.notes.length === 0) return null;
  return (
    <details className="review-panel__coverage" data-testid="review-coverage">
      <summary>
        {coverage.state === "partial" ? "Comparison has limits" : "Comparison details"}
      </summary>
      {coverage.notes.length ? (
        <ul>
          {coverage.notes.map((note, index) => (
            <li key={index}>{note}</li>
          ))}
        </ul>
      ) : (
        <p>Some changes could not be included.</p>
      )}
    </details>
  );
}

function formatCaptureTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const TREE_VISIBLE_KEY = "pi-gui.review-tree-visible";

/** Whether the changed-file tree shows beside the diff; a window preference like pane widths. */
function useReviewTreeVisible() {
  const [visible, setVisible] = useState(() => {
    try {
      return localStorage.getItem(TREE_VISIBLE_KEY) !== "false";
    } catch {
      return true;
    }
  });
  const update = useCallback((next: boolean) => {
    setVisible(next);
    try {
      localStorage.setItem(TREE_VISIBLE_KEY, String(next));
    } catch {
      // The toggle still applies for this window when preferences cannot be saved.
    }
  }, []);
  return [visible, update] as const;
}
