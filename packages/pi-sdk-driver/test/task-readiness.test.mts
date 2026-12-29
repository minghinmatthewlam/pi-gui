import assert from "node:assert/strict";
import test from "node:test";
import {
  clampChecklistText,
  needsClarificationBeforeEdit,
  taskReadinessExtension,
  updateTaskReadiness,
} from "../dist/task-readiness.js";

const request = {
  id: "request",
  type: "message",
  message: { role: "user", content: "Fix the exporter" },
};
const criteria = [{ id: "build", check: "The project builds", status: "pending" }];

await test("window discovery and release cannot verify a rendered runtime UI", () => {
  for (const action of ["list", "release"]) {
    const entries = [
      request,
      {
        type: "message",
        message: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "windows",
              name: "computer_use",
              arguments: { action, query: "OwnZapret" },
            },
          ],
        },
      },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolName: "computer_use",
          toolCallId: "windows",
          isError: false,
          content: [{ type: "text", text: '[{"title":"OwnZapret"}]' }],
        },
      },
    ];
    assert.throws(
      () =>
        updateTaskReadiness(entries, {
          criteria: [
            {
              id: "ui",
              check: "runtime OwnZapret UI layout works",
              status: "verified",
              reason: "The OwnZapret window was found",
              evidence: "windows",
            },
          ],
        }),
      /window discovery|observation|runtime|verification/i,
    );
  }
});

await test("pending acceptance criteria can be refined but verified ones cannot", () => {
  const state = updateTaskReadiness([request], {
    criteria: [
      { id: "export", check: "require('./solution.cjs') returns a function", status: "pending" },
    ],
  });
  const saved = { customType: "pi-gui.readiness.v1", data: state };
  const revisionCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "revision1",
          name: "bash",
          arguments: { command: "npm run build" },
        },
      ],
    },
  };
  const revisionResult = {
    type: "message",
    message: { role: "toolResult", toolName: "bash", isError: false, toolCallId: "revision1" },
  };
  assert.throws(
    () =>
      updateTaskReadiness([request, revisionCall, revisionResult, saved], {
        criteria: [
          {
            id: "export",
            check: "require('./solution.cjs').median returns a function",
            status: "pending",
          },
        ],
      }),
    /revised:true/,
  );
  const refined = updateTaskReadiness([request, revisionCall, revisionResult, saved], {
    criteria: [
      {
        id: "export",
        check: "require('./solution.cjs').median returns a function",
        status: "pending",
        revised: true,
        reason: "The user's requirement is median, not just a function export",
        evidence: "revision1",
      },
    ],
  });
  assert.equal(refined.criteria[0]?.check, "require('./solution.cjs').median returns a function");
  assert.equal(refined.criteria[0]?.revised, true);

  const pending = { customType: "pi-gui.readiness.v1", data: refined };
  const checkCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "check1", name: "bash", arguments: { command: "npm run build" } },
      ],
    },
  };
  const checkResult = {
    type: "message",
    message: { role: "toolResult", toolName: "bash", isError: false, toolCallId: "check1" },
  };
  const verified = updateTaskReadiness([request, pending, checkCall, checkResult], {
    criteria: [
      { id: "build", check: "The project builds", status: "verified", evidence: "check1" },
    ],
  });
  const frozen = { customType: "pi-gui.readiness.v1", data: verified };
  assert.throws(
    () =>
      updateTaskReadiness([request, frozen, checkCall, checkResult], {
        criteria: [{ id: "build", check: "The project builds successfully", status: "pending" }],
      }),
    /verified.*fixed/i,
  );
  assert.equal(
    updateTaskReadiness([request, frozen, checkCall, checkResult], {}).criteria.find(
      (row) => row.id === "build",
    )?.check,
    "The project builds",
  );
});

await test("latest evidence resolves deterministically to the latest eligible check after the last edit", () => {
  const edit = {
    type: "message",
    message: { role: "toolResult", toolName: "edit", isError: false, toolCallId: "edit1" },
  };
  const buildCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "build-check",
          name: "bash",
          arguments: { command: "npm run build" },
        },
      ],
    },
  };
  const buildResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "build-check",
      isError: false,
      content: [{ type: "text", text: "build passed" }],
    },
  };
  const testCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "test-check", name: "bash", arguments: { command: "npm test" } },
      ],
    },
  };
  const testResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "test-check",
      isError: false,
      content: [{ type: "text", text: "tests passed" }],
    },
  };
  const branch = [request, edit, buildCall, buildResult, testCall, testResult];
  const state = updateTaskReadiness(branch, {
    criteria: [
      { id: "build", check: "The project builds", status: "verified", evidence: "latest" },
    ],
  });
  assert.equal(state.criteria[0]?.status, "verified");
  assert.equal(state.criteria[0]?.evidence, "build-check");
  assert.equal(state.latestEvidence, "test-check");

  const testOnly = updateTaskReadiness(branch, {
    criteria: [{ id: "test", check: "The tests pass", status: "verified", evidence: "last" }],
  });
  assert.equal(testOnly.criteria[0]?.evidence, "test-check");

  assert.throws(
    () =>
      updateTaskReadiness([request], {
        criteria: [{ id: "test", check: "The tests pass", status: "verified", evidence: "latest" }],
      }),
    /needs a successful verification check/,
  );
});

await test("natural-language criteria and tsc match their successful checks", () => {
  const naturalCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "utf8-check",
          name: "bash",
          arguments: { command: "node --test test/export.test.js" },
        },
      ],
    },
  };
  const naturalResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "utf8-check",
      isError: false,
      content: [{ type: "text", text: "utf-8 output verified" }],
    },
  };
  const natural = updateTaskReadiness([request, naturalCall, naturalResult], {
    criteria: [
      {
        id: "utf8",
        check: "Exporter keeps UTF-8 output",
        status: "verified",
        evidence: "utf8-check",
      },
    ],
  });
  assert.equal(natural.criteria[0]?.status, "verified");

  const stemCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "math-check",
          name: "bash",
          arguments: { command: "node --test test/math.test.js" },
        },
      ],
    },
  };
  const stemResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "math-check",
      isError: false,
      content: [{ type: "text", text: "pass 1" }],
    },
  };
  const stem = updateTaskReadiness([request, stemCall, stemResult], {
    criteria: [
      {
        id: "sum",
        check: "src/math.js sum returns a + b",
        status: "verified",
        evidence: "math-check",
      },
    ],
  });
  assert.equal(stem.criteria[0]?.status, "verified");

  const tscCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "tsc1", name: "bash", arguments: { command: "tsc --noEmit" } },
      ],
    },
  };
  const tscResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "tsc1",
      isError: false,
      content: [{ type: "text", text: "0 errors" }],
    },
  };
  const typed = updateTaskReadiness([request, tscCall, tscResult], {
    criteria: [{ id: "types", check: "Typecheck passes", status: "verified", evidence: "tsc1" }],
  });
  assert.equal(typed.criteria[0]?.status, "verified");
});

await test("rejected evidence names the checks that are eligible after the last edit", () => {
  const edit = {
    type: "message",
    message: { role: "toolResult", toolName: "edit", isError: false, toolCallId: "edit1" },
  };
  const checkCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "check1", name: "bash", arguments: { command: "npm run build" } },
      ],
    },
  };
  const checkResult = {
    type: "message",
    message: { role: "toolResult", toolName: "bash", isError: false, toolCallId: "check1" },
  };
  assert.throws(
    () =>
      updateTaskReadiness([request, edit, checkCall, checkResult], {
        criteria: [{ id: "build", check: "Build passes", status: "verified", evidence: "missing" }],
      }),
    (error: Error) => {
      assert.match(
        error.message,
        /Eligible checks after the last edit: check1 \("npm run build"\)/,
      );
      assert.match(error.message, /Use evidence "check1" directly/);
      assert.match(error.message, /never synthesize IDs such as call_bash_1/);
      return true;
    },
  );
});

await test("an obsolete or unverifiable criterion can be removed with a reason", () => {
  const state = updateTaskReadiness([request], {
    criteria: [
      { id: "clarify", check: "Questions were answered in chat", status: "pending" },
      { id: "build", check: "The project builds", status: "pending" },
    ],
  });
  const saved = { customType: "pi-gui.readiness.v1", data: state };
  assert.throws(
    () =>
      updateTaskReadiness([request, saved], {
        criteria: [{ id: "clarify", remove: true }],
      }),
    /needs a reason/,
  );
  const updated = updateTaskReadiness([request, saved], {
    criteria: [{ id: "clarify", remove: true, reason: "Answered in chat; not checkable" }],
  });
  assert.deepEqual(
    updated.criteria.map((row) => row.id),
    ["build"],
  );
});

await test("a status update names only the id and keeps the saved check", () => {
  // Session 01a245df: marking work done failed because check was repeated from memory.
  const state = updateTaskReadiness([request], { criteria });
  const saved = { customType: "pi-gui.readiness.v1", data: state };
  const updated = updateTaskReadiness([request, saved], {
    criteria: [{ id: "build", status: "blocked", reason: "Desktop app is not running" }],
  });
  assert.deepEqual(updated.criteria, [
    {
      id: "build",
      check: "The project builds",
      status: "blocked",
      reason: "Desktop app is not running",
    },
  ]);
  assert.throws(
    () => updateTaskReadiness([request], { criteria: [{ id: "build", status: "pending" }] }),
    /check \(1–180 characters\)/,
  );
});
const write = {
  type: "message",
  message: { role: "toolResult", toolName: "edit", isError: false, toolCallId: "edit1" },
};
const call = {
  type: "message",
  message: {
    role: "assistant",
    content: [
      { type: "toolCall", id: "check1", name: "bash", arguments: { command: "npm run build" } },
    ],
  },
};
const check = {
  type: "message",
  message: { role: "toolResult", toolName: "bash", isError: false, toolCallId: "check1" },
};
await test("GUI checks can verify only their matching criterion and later GUI input invalidates them", () => {
  const result = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "computer_use",
      toolCallId: "gui",
      isError: false,
      details: {
        verification: { success: true, check: "GUI element: Fixture text = done" },
        computerUse: { mutated: false },
      },
    },
  };
  const update = {
    criteria: [
      { id: "gui", check: "GUI element: Fixture text = done", status: "verified", evidence: "gui" },
    ],
  };
  const state = updateTaskReadiness([request, result], update);
  assert.equal(state.criteria[0]?.status, "verified");
  assert.throws(
    () =>
      updateTaskReadiness([request, result], {
        criteria: [{ id: "build", check: "Project builds", status: "verified", evidence: "gui" }],
      }),
    /relevance|criterion/i,
  );
  const saved = { customType: "pi-gui.readiness.v1", data: state };
  const observation = {
    ...result,
    message: {
      ...result.message,
      toolCallId: "observe",
      details: { computerUse: { mutated: false } },
    },
  };
  assert.equal(
    updateTaskReadiness([request, result, saved, observation], {}).criteria[0]?.status,
    "verified",
    "Read-only GUI observation must not invalidate evidence by itself.",
  );
  const mutation = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "computer_use",
      toolCallId: "click",
      isError: false,
      details: { computerUse: { mutated: true } },
    },
  };
  assert.equal(
    updateTaskReadiness([request, result, saved, mutation], {}).criteria[0]?.status,
    "pending",
  );
  const failedObservation = {
    ...result,
    message: {
      ...result.message,
      toolCallId: "later",
      details: {
        ...result.message.details,
        verification: { success: false, check: result.message.details.verification.check },
      },
    },
  };
  assert.equal(
    updateTaskReadiness([request, result, saved, failedObservation], {}).criteria[0]?.status,
    "pending",
  );
});

await test("deterministic file verification supplies evidence only when it actually succeeds", () => {
  const result = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "project_verify",
      toolCallId: "files",
      isError: false,
      details: { verification: { success: true, check: "files" } },
    },
  };
  const update = {
    criteria: [
      { id: "file", check: "Output file is present", status: "verified", evidence: "files" },
    ],
  };
  assert.equal(
    updateTaskReadiness([request, write, result], update).criteria[0]?.status,
    "verified",
  );
  assert.throws(
    () =>
      updateTaskReadiness(
        [request, write, { ...result, message: { ...result.message, isError: true } }],
        update,
      ),
    /successful check/,
  );
  assert.throws(
    () =>
      updateTaskReadiness(
        [request, write, { ...result, message: { ...result.message, details: {} } }],
        update,
      ),
    /successful check/,
  );
});

await test("verified update without evidence cites the latest matching eligible check", () => {
  const state = updateTaskReadiness([request, call, check], {
    criteria: [{ id: "build", check: "Build passes", status: "verified" }],
  });
  assert.equal(state.criteria[0]?.status, "verified");
  assert.equal(state.criteria[0]?.evidence, "check1");
});

await test("verified criteria require a successful check after the last edit", () => {
  const pending = updateTaskReadiness([request], { criteria });
  const saved = { type: "custom", customType: "pi-gui.readiness.v1", data: pending };
  const update = { criteria: [{ ...criteria[0], status: "verified", evidence: "check1" }] };
  const state = updateTaskReadiness([request, saved, write, call, check], update);
  assert.equal(state.criteria[0]?.status, "verified");
  assert.throws(
    () =>
      updateTaskReadiness(
        [request, saved, write, call, { ...check, message: { ...check.message, isError: true } }],
        update,
      ),
    /successful check/,
  );
  assert.throws(
    () => updateTaskReadiness([request, saved, call, check, write], update),
    /after the last edit/,
  );
  assert.throws(() => updateTaskReadiness([request, saved], update), /successful check/);
  const echo = {
    ...call,
    message: {
      ...call.message,
      content: [{ ...call.message.content[0], arguments: { command: "echo npm run build" } }],
    },
  };
  assert.throws(
    () => updateTaskReadiness([request, saved, echo, check], update),
    /successful check/,
  );
});

await test("later edits invalidate evidence and new user requests have separate criteria", () => {
  const done = updateTaskReadiness([request, write, call, check], {
    criteria: [{ ...criteria[0], status: "verified", evidence: "check1" }],
  });
  const saved = { type: "custom", customType: "pi-gui.readiness.v1", data: done };
  assert.equal(
    updateTaskReadiness([request, write, call, check, saved, write], {}).criteria[0]?.status,
    "pending",
  );
  assert.throws(
    () => updateTaskReadiness([request, saved, { ...request, id: "other" }], {}),
    /criteria/,
  );
  assert.throws(
    () =>
      updateTaskReadiness([request], { criteria: [{ ...criteria[0], status: "not_applicable" }] }),
    /reason/,
  );
  assert.throws(
    () =>
      updateTaskReadiness([request, call, check], {
        criteria: [{ ...criteria[0], status: "verified", evidence: "edit1" }],
      }),
    /successful check/,
  );
});

await test("custom verification commands need an explanation and old-task evidence is rejected", () => {
  const custom = {
    ...call,
    message: {
      ...call.message,
      content: [
        { ...call.message.content[0], arguments: { command: "node scripts/verify-export.js" } },
      ],
    },
  };
  const update = {
    criteria: [
      {
        ...criteria[0],
        status: "verified",
        evidence: "check1",
        reason: "Checks exported JSON against the schema",
      },
    ],
  };
  assert.equal(
    updateTaskReadiness([request, custom, check], update).criteria[0]?.status,
    "verified",
  );
  assert.throws(
    () => updateTaskReadiness([request, custom, check, { ...request, id: "next" }], update),
    /after the last edit/,
  );
});

await test("standalone custom node checks are surfaced as reason-required latest candidates", () => {
  const customCall = {
    ...call,
    message: {
      ...call.message,
      content: [
        {
          ...call.message.content[0],
          id: "highlight1",
          arguments: { command: "node tmp-highlight-test.cjs" },
        },
      ],
    },
  };
  const customResult = {
    ...check,
    message: {
      ...check.message,
      toolCallId: "highlight1",
      content: [{ type: "text", text: "highlight output ok" }],
    },
  };
  const entry = {
    criteria: [
      { id: "highlight", check: "Highlight test exits 0", status: "verified", evidence: "latest" },
    ],
  };
  assert.throws(
    () => updateTaskReadiness([request, customCall, customResult], entry),
    (error: Error) => {
      assert.match(error.message, /custom Node checks need a criterion reason/i);
      assert.match(error.message, /highlight1 \("node tmp-highlight-test\.cjs"\)/);
      return true;
    },
  );
  const resolved = updateTaskReadiness([request, customCall, customResult], {
    criteria: [
      {
        ...entry.criteria[0],
        reason: "tmp-highlight-test.cjs verifies highlight output",
      },
    ],
  });
  assert.equal(resolved.criteria[0]?.status, "verified");
  assert.equal(resolved.criteria[0]?.evidence, "highlight1");
});

await test("confirmed read-only custom Node checks verify latest without a reason", () => {
  const customCall = {
    ...call,
    message: {
      ...call.message,
      content: [
        {
          ...call.message.content[0],
          id: "highlight-ro",
          arguments: { command: "node tmp-highlight-test.cjs" },
        },
      ],
    },
  };
  const entry = {
    criteria: [
      { id: "highlight", check: "Highlight test exits 0", status: "verified", evidence: "latest" },
    ],
  };
  const readOnlyResult = {
    ...check,
    message: {
      ...check.message,
      toolCallId: "highlight-ro",
      content: [{ type: "text", text: "highlight output ok" }],
      details: { piGuiWorkspace: { changed: false } },
    },
  };
  const resolved = updateTaskReadiness([request, customCall, readOnlyResult], entry);
  assert.equal(resolved.criteria[0]?.status, "verified");
  assert.equal(resolved.criteria[0]?.evidence, "highlight-ro");

  const uncertainResult = {
    ...readOnlyResult,
    message: { ...readOnlyResult.message, details: { piGuiWorkspace: { changed: true } } },
  };
  assert.throws(
    () => updateTaskReadiness([request, customCall, uncertainResult], entry),
    /needs a successful verification check|custom Node checks need a criterion reason/i,
  );
});

await test("a no-op command cannot verify a criterion even with a reason", () => {
  for (const command of [
    "true",
    "exit 0",
    'powershell -NoProfile -Command "exit 0"',
    'node -e "process.exit(0)"',
  ]) {
    const noop = {
      ...call,
      message: {
        ...call.message,
        content: [{ ...call.message.content[0], arguments: { command } }],
      },
    };
    assert.throws(
      () =>
        updateTaskReadiness([request, noop, check], {
          criteria: [
            {
              ...criteria[0],
              status: "verified",
              evidence: "check1",
              reason: "Custom check",
            },
          ],
        }),
      /successful check/,
      command,
    );
  }
});

await test("checkpoints retain stage and next step, with explicit continuation across requests", () => {
  const state = updateTaskReadiness([request], {
    criteria,
    stage: "Implementing",
    next: "Run the exporter test",
  });
  const saved = { type: "custom", customType: "pi-gui.readiness.v1", data: state };
  const followup = { ...request, id: "continue" };
  const resumed = updateTaskReadiness([request, saved, followup], { resume: true });
  assert.equal(resumed.stage, "Implementing");
  assert.equal(resumed.next, "Run the exporter test");
  assert.equal(resumed.taskId, "request");
  assert.equal(resumed.requestId, "continue");
  assert.throws(() => updateTaskReadiness([request, saved], { stage: "x".repeat(181) }), /stage/);
});

await test("shell commands invalidate old evidence even when a command fails after writing", () => {
  const done = updateTaskReadiness([request, call, check], {
    criteria: [{ ...criteria[0], status: "verified", evidence: "check1" }],
  });
  const saved = { type: "custom", customType: "pi-gui.readiness.v1", data: done };
  for (const isError of [false, true]) {
    const shell = {
      type: "message",
      message: { role: "toolResult", toolName: "powershell", toolCallId: "mutate", isError },
    };
    assert.equal(
      updateTaskReadiness([request, call, check, saved, shell], {}).criteria[0]?.status,
      "pending",
    );
  }
});

await test("unrelated build evidence cannot verify behavior without an explanation", () => {
  assert.throws(
    () =>
      updateTaskReadiness([request, call, check], {
        criteria: [
          { id: "utf8", check: "Exporter preserves UTF-8", status: "verified", evidence: "check1" },
        ],
      }),
    /explain|reason|relevance/i,
  );
});

await test("a nonempty file assertion cannot stand in for a passing build", () => {
  const files = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "project_verify",
      toolCallId: "files",
      isError: false,
      details: { verification: { success: true, check: "files" } },
    },
  };
  assert.throws(
    () =>
      updateTaskReadiness([request, files], {
        criteria: [{ ...criteria[0], status: "verified", evidence: "files" }],
      }),
    /relevance|match/i,
  );
  const oldSaved = {
    type: "custom",
    customType: "pi-gui.readiness.v1",
    data: {
      taskId: "request",
      criteria: [{ ...criteria[0], status: "verified", evidence: "files" }],
    },
  };
  assert.equal(updateTaskReadiness([request, files, oldSaved], {}).criteria[0]?.status, "pending");
});

await test("independent checks remain usable when the runtime observed unchanged source metadata", () => {
  const stable = {
    ...check,
    message: { ...check.message, details: { piGuiWorkspace: { changed: false } } },
  };
  const secondCall = {
    ...call,
    message: {
      ...call.message,
      content: [
        { type: "toolCall", id: "check2", name: "bash", arguments: { command: "npm test" } },
      ],
    },
  };
  const secondResult = { ...stable, message: { ...stable.message, toolCallId: "check2" } };
  const result = updateTaskReadiness([request, call, stable, secondCall, secondResult], {
    criteria: [
      { id: "build", check: "The build passes", status: "verified", evidence: "check1" },
      { id: "test", check: "The tests pass", status: "verified", evidence: "check2" },
    ],
  });
  assert.deepEqual(
    result.criteria.map((row) => row.status),
    ["verified", "verified"],
  );
});

// Session 01a247f7: a 200+ character stage and next were rejected twice and the run stalled on
// discovery. The limit is cosmetic; clamping keeps the checkpoint update valid.
await test("overlong criterion check and reason are clamped before validation", () => {
  const longCheck = "C".repeat(210);
  const longReason = "R".repeat(280);
  const clamped = clampChecklistText({
    criteria: [
      { id: "long", check: longCheck, reason: longReason, status: "pending" },
      { id: "short", check: "Build passes", status: "pending" },
      "untouched",
    ],
  }) as { criteria: { check: string; reason?: string }[] };
  assert.equal(clamped.criteria[0]?.check.length, 180);
  assert.match(clamped.criteria[0]?.check ?? "", /…$/);
  assert.equal(clamped.criteria[0]?.reason?.length, 240);
  assert.match(clamped.criteria[0]?.reason ?? "", /…$/);
  assert.equal(clamped.criteria[1]?.check, "Build passes");
  assert.equal(clamped.criteria[2], "untouched");
  assert.equal(clampChecklistText(null), null);
});

await test("over-long checkpoint text is clamped instead of rejecting the call", () => {
  const long = "Discovery of the temperature widget ".repeat(8).trim();
  const clamped = clampChecklistText({ stage: long, next: long }) as {
    stage: string;
    next: string;
  };
  assert.equal(clamped.stage.length, 180);
  assert.equal(clamped.next.length, 180);
  assert.match(clamped.stage, /…$/);
  assert.deepEqual(clampChecklistText({ stage: "fix", next: "" }), { stage: "fix", next: "" });
  assert.equal(clampChecklistText(null), null);
});

await test("a plausible reason cannot make an unrelated typecheck verify a file criterion", () => {
  const call = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "csc",
          name: "bash",
          arguments: { command: "csc /out:typecheck.dll Assets/Scripts/*.cs" },
        },
      ],
    },
  };
  const result = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "csc",
      isError: false,
      content: [{ type: "text", text: "0 errors, 29 warnings" }],
    },
  };
  assert.throws(
    () =>
      updateTaskReadiness([request, call, result], {
        criteria: [
          {
            id: "input",
            check: "Active Input Handling set to Old in ProjectSettings.asset",
            status: "verified",
            evidence: "csc",
            reason: "the typecheck passed with zero errors",
          },
        ],
      }),
    /does not mention anything this criterion is about/,
  );
});

await test("a check whose command names the criterion is accepted", () => {
  const call = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "settings",
          name: "project_verify",
          arguments: {
            check: "files",
            files: [{ path: "ProjectSettings.asset", contains: "activeInputHandler: 0" }],
          },
        },
      ],
    },
  };
  const result = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "project_verify",
      toolCallId: "settings",
      isError: false,
      details: { verification: { success: true, check: "files" } },
      content: [{ type: "text", text: "Verified 1 nonempty files: ProjectSettings.asset" }],
    },
  };
  const state = updateTaskReadiness([request, call, result], {
    criteria: [
      {
        id: "input",
        check: "Active Input Handling set to Old in ProjectSettings.asset",
        status: "verified",
        evidence: "settings",
      },
    ],
  });
  assert.equal(state.criteria[0]?.status, "verified");
});

await test("copies under _verify cannot stand in for the real project files", () => {
  const call = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "copies",
          name: "project_verify",
          arguments: {
            check: "files",
            files: [{ path: "_verify/manifest.json", contains: "com.unity.cinemachine" }],
          },
        },
      ],
    },
  };
  const result = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "project_verify",
      toolCallId: "copies",
      isError: false,
      details: { verification: { success: true, check: "files" } },
      content: [{ type: "text", text: "Verified 1 nonempty files: _verify/manifest.json" }],
    },
  };
  assert.throws(
    () =>
      updateTaskReadiness([request, call, result], {
        criteria: [
          {
            id: "cinemachine",
            check: "Cinemachine package in manifest.json",
            status: "verified",
            evidence: "copies",
          },
        ],
      }),
    /verified copies under _verify/,
  );
});

await test("a runtime criterion rejects a build but accepts an MCP console or play-mode check", () => {
  const buildCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "build", name: "bash", arguments: { command: "npm run build" } },
      ],
    },
  };
  const buildResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "build",
      isError: false,
      content: [{ type: "text", text: "build passed" }],
    },
  };
  assert.throws(
    () =>
      updateTaskReadiness([request, buildCall, buildResult], {
        criteria: [
          {
            id: "console",
            check: "Console has no errors after the build",
            status: "verified",
            evidence: "build",
            reason: "the build passed",
          },
        ],
      }),
    /runtime behavior/,
  );

  const consoleCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "console",
          name: "mcp__unity__read_console",
          arguments: { action: "get", types: ["error"] },
        },
      ],
    },
  };
  const consoleResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "mcp__unity__read_console",
      toolCallId: "console",
      isError: false,
      content: [{ type: "text", text: "0 errors" }],
    },
  };
  const accepted = updateTaskReadiness([request, consoleCall, consoleResult], {
    criteria: [
      {
        id: "console",
        check: "Console has no errors after the build",
        status: "verified",
        evidence: "console",
        reason: "read the Unity console after entering play mode",
      },
    ],
  });
  assert.equal(accepted.criteria[0]?.status, "verified");

  const playCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "play",
          name: "mcp__unity__manage_editor",
          arguments: { action: "play" },
        },
      ],
    },
  };
  const playResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "mcp__unity__manage_editor",
      toolCallId: "play",
      isError: false,
      content: [{ type: "text", text: "entered play mode" }],
    },
  };
  const running = updateTaskReadiness([request, playCall, playResult], {
    criteria: [
      {
        id: "scene",
        check: "Scene runs in play mode without missing components",
        status: "verified",
        evidence: "play",
        reason: "entered play mode and inspected the scene",
      },
    ],
  });
  assert.equal(running.criteria[0]?.status, "verified");
});

// Session 01a26f09: a criterion about visible UI behavior was closed with project_verify
// {"check":"files"} asserting the presence of a comment string in the source. A file
// assertion proves the source contains text, not that the user sees the behavior.
const filesCall = {
  type: "message",
  message: {
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id: "files",
        name: "project_verify",
        arguments: {
          check: "files",
          files: [{ path: "apps/desktop/src/x.tsx", contains: "hidden by default" }],
        },
      },
    ],
  },
};
const filesResult = {
  type: "message",
  message: {
    role: "toolResult",
    toolName: "project_verify",
    toolCallId: "files",
    isError: false,
    content: [{ type: "text", text: "Verified 1 nonempty files: apps/desktop/src/x.tsx" }],
    details: {
      verification: {
        success: true,
        check: "files",
        files: ["apps/desktop/src/x.tsx"],
      },
    },
  },
};

await test("a file assertion cannot verify behavior the user can see", () => {
  assert.throws(
    () =>
      updateTaskReadiness([request, filesCall, filesResult], {
        criteria: [
          {
            id: "stage-rows",
            check: "`apps/desktop/src/x.tsx` keeps the Stage and Next rows hidden until hover",
            status: "verified",
            evidence: "files",
            reason: "the file contains the hide rule",
          },
        ],
      }),
    /visible behavior|file assertion|runtime/i,
  );

  // The same assertion is still valid evidence for a structural criterion.
  const structural = updateTaskReadiness([request, filesCall, filesResult], {
    criteria: [
      {
        id: "component-exists",
        check: "`apps/desktop/src/x.tsx` is a nonempty component file",
        status: "verified",
        evidence: "files",
        reason: "the file exists and is not empty",
      },
    ],
  });
  assert.equal(structural.criteria[0]?.status, "verified");
});

await test("a criterion cannot be reworded into a weaker acceptance text", () => {
  const revisionCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "revision", name: "bash", arguments: { command: "npm run build" } },
      ],
    },
  };
  const revisionResult = {
    type: "message",
    message: { role: "toolResult", toolName: "bash", isError: false, toolCallId: "revision" },
  };
  const saved = {
    customType: "pi-gui.readiness.v1",
    data: {
      taskId: "request",
      stage: "Discovery done",
      criteria: [
        {
          id: "mcp-panel",
          check: "Sidebar MCP panel shows enabled count and panel header next to Settings",
          status: "pending",
        },
      ],
    },
  };
  assert.throws(
    () =>
      updateTaskReadiness([request, revisionCall, revisionResult, saved], {
        criteria: [
          {
            id: "mcp-panel",
            check: "`mcp-status.tsx` renders a pill",
            status: "pending",
            revised: true,
            reason: "the old wording is hard to prove",
            evidence: "revision",
          },
        ],
      }),
    /weaker|dropped|keep the accepted/i,
  );

  // Adding detail keeps every accepted term and stays allowed.
  const clarified = updateTaskReadiness([request, revisionCall, revisionResult, saved], {
    criteria: [
      {
        id: "mcp-panel",
        check:
          "Sidebar MCP panel shows enabled count and panel header next to Settings, labelled as configured",
        status: "pending",
        revised: true,
        reason: "the snapshot carries configuration, not live connection state",
        evidence: "revision",
      },
    ],
  });
  assert.equal(
    clarified.criteria[0]?.check,
    "Sidebar MCP panel shows enabled count and panel header next to Settings, labelled as configured",
  );
});

await test("nested codemode verification is valid evidence and a read-only codemode keeps it verified", () => {
  const nestedRequest = {
    id: "nested-request",
    type: "message",
    message: { role: "user", content: "Run the tests" },
  };
  const codemodeCall = {
    id: "codemode-call",
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "code1",
          name: "codemode",
          arguments: { code: "await tools.project_verify({ check: 'test' })" },
        },
      ],
    },
  };
  const nestedResult = {
    id: "nested-result",
    type: "message",
    message: {
      role: "toolResult",
      toolName: "codemode",
      toolCallId: "code1",
      isError: false,
      content: [{ type: "text", text: "Script completed" }],
      nestedCalls: {
        complete: true,
        calls: [
          { id: "code1/1", name: "project_verify", status: "ok", arguments: { check: "test" } },
          { id: "code1/2", name: "task_checklist", status: "ok", arguments: {} },
        ],
      },
    },
  };
  const verified = updateTaskReadiness([nestedRequest, codemodeCall, nestedResult], {
    criteria: [{ id: "tests", check: "Tests pass", status: "verified", evidence: "code1/1" }],
  });
  assert.equal(verified.criteria[0]?.status, "verified");

  const request = {
    id: "read-only-request",
    type: "message",
    message: { role: "user", content: "Run the tests" },
  };
  const checkCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "check1", name: "bash", arguments: { command: "node --test" } },
      ],
    },
  };
  const checkResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "check1",
      isError: false,
      content: [{ type: "text", text: "ok" }],
    },
  };
  const state = updateTaskReadiness([request, checkCall, checkResult], {
    criteria: [{ id: "tests", check: "Tests pass", status: "verified", evidence: "check1" }],
  });
  const saved = { type: "custom", customType: "pi-gui.readiness.v1", data: state };
  const readOnlyCodemode = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "codemode",
      toolCallId: "code2",
      isError: false,
      content: [{ type: "text", text: "Script completed" }],
      nestedCalls: {
        complete: true,
        calls: [{ id: "code2/1", name: "task_checklist", status: "ok", arguments: {} }],
      },
    },
  };
  const after = updateTaskReadiness([request, checkCall, checkResult, saved, readOnlyCodemode], {
    resume: true,
  });
  assert.equal(after.criteria[0]?.status, "verified");

  const codeCodemode = {
    ...readOnlyCodemode,
    message: {
      ...readOnlyCodemode.message,
      nestedCalls: {
        complete: true,
        calls: [
          {
            id: "code3/1",
            name: "code",
            status: "ok",
            arguments: { action: "refs", symbol: "verifySession" },
          },
        ],
      },
    },
  };
  const afterCode = updateTaskReadiness([request, checkCall, checkResult, saved, codeCodemode], {
    resume: true,
  });
  assert.equal(
    afterCode.criteria[0]?.status,
    "verified",
    "Read-only nested code navigation must not invalidate evidence.",
  );
});

await test("persisted SDK codemode details keep verified readiness across zero-call and read-only scripts", () => {
  const request = {
    id: "persisted-request",
    type: "message",
    message: { role: "user", content: "Run the tests" },
  };
  const checkCall = {
    id: "check-call",
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "check1", name: "bash", arguments: { command: "node --test" } },
      ],
    },
  };
  const checkResult = {
    id: "check-result",
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "check1",
      isError: false,
      content: [{ type: "text", text: "ok" }],
    },
  };
  const state = updateTaskReadiness([request, checkCall, checkResult], {
    criteria: [{ id: "tests", check: "Tests pass", status: "verified", evidence: "check1" }],
  });
  const saved = { type: "custom", customType: "pi-gui.readiness.v1", data: state };
  const emptyScript = {
    id: "empty-script",
    type: "message",
    message: {
      role: "toolResult",
      toolName: "codemode",
      toolCallId: "code-empty",
      isError: false,
      content: [{ type: "text", text: "Script completed" }],
      details: { calls: [] },
    },
  };
  const afterEmpty = updateTaskReadiness([request, checkCall, checkResult, saved, emptyScript], {
    resume: true,
  });
  assert.equal(
    afterEmpty.criteria[0]?.status,
    "verified",
    "A persisted codemode result with no nested calls must not invalidate evidence.",
  );
  const readScript = {
    id: "read-script",
    type: "message",
    message: {
      role: "toolResult",
      toolName: "codemode",
      toolCallId: "code-read",
      isError: false,
      content: [{ type: "text", text: "Script completed" }],
      details: {
        calls: [
          {
            id: "code-read/1",
            name: "read",
            args: JSON.stringify({ path: "src/app.ts" }),
            status: "ok",
          },
          {
            id: "code-read/2",
            name: "bash",
            args: JSON.stringify({ command: "Get-ChildItem src" }),
            status: "ok",
          },
        ],
      },
    },
  };
  const afterRead = updateTaskReadiness(
    [request, checkCall, checkResult, saved, emptyScript, readScript],
    { resume: true },
  );
  assert.equal(afterRead.criteria[0]?.status, "verified");
  const editScript = {
    id: "edit-script",
    type: "message",
    message: {
      role: "toolResult",
      toolName: "codemode",
      toolCallId: "code-edit",
      isError: false,
      content: [{ type: "text", text: "Script completed" }],
      details: {
        calls: [
          {
            id: "code-edit/1",
            name: "edit",
            args: JSON.stringify({ path: "src/app.ts", edits: [] }),
            status: "ok",
          },
        ],
      },
    },
  };
  const afterEdit = updateTaskReadiness(
    [request, checkCall, checkResult, saved, emptyScript, readScript, editScript],
    { resume: true },
  );
  assert.equal(afterEdit.criteria[0]?.status, "pending");
  assert.match(afterEdit.criteria[0]?.reason ?? "", /Code changed/);
});

await test("deliverable file evidence mentions schema fields for criterion matching", () => {
  const entries = [
    request,
    {
      type: "message",
      message: {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "deliverable-check",
            name: "project_verify",
            arguments: {
              check: "files",
              files: [
                {
                  path: "out/report.json",
                  format: "json",
                  schema: {
                    type: "object",
                    required: ["total"],
                    properties: { total: { type: "number" } },
                  },
                },
              ],
              only: ["out"],
            },
          },
        ],
      },
    },
    {
      type: "message",
      message: {
        role: "toolResult",
        toolName: "project_verify",
        toolCallId: "deliverable-check",
        isError: false,
        content: [{ type: "text", text: "Verified 1 nonempty files: out/report.json" }],
        details: { verification: { success: true, check: "files" } },
      },
    },
  ];
  const saved = updateTaskReadiness(entries, {
    criteria: [
      {
        id: "report",
        check: 'Deliverable includes the required "total" field',
        status: "pending",
      },
    ],
  });
  const verified = updateTaskReadiness(
    [...entries, { customType: "pi-gui.readiness.v1", data: saved }],
    { criteria: [{ id: "report", status: "verified", evidence: "deliverable-check" }] },
  );
  assert.equal(saved.criteria[0]?.status, "pending");
  assert.equal(verified.criteria[0]?.status, "verified");
  assert.equal(verified.criteria[0]?.evidence, "deliverable-check");
});

await test("behavior test evidence matches criteria containing JSON and slash literals", () => {
  const edit = {
    type: "message",
    message: { role: "toolResult", toolName: "edit", isError: false, toolCallId: "edit1" },
  };
  const call = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "server-check",
          name: "bash",
          arguments: { command: "node --test --test-isolation=none test/server.test.js" },
        },
      ],
    },
  };
  const result = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "server-check",
      isError: false,
      content: [
        {
          type: "text",
          text: [
            "✔ serves an existing file by id (31ms)",
            "✔ returns 404 JSON for a missing file by id (9ms)",
            "✔ rejects parent-directory traversal (3ms)",
            "✔ rejects absolute paths (2ms)",
            "✔ rejects sibling-prefix escapes (2ms)",
            "✔ rejects symlink escapes and serves legitimate nested paths (3ms)",
          ].join("\n"),
        },
      ],
    },
  };
  const state = updateTaskReadiness([request, edit, call, result], {
    criteria: [
      {
        id: "missing-404",
        check:
          'GET /files/:id with a missing file returns 404 JSON {"error":"not found"} without crashing the server',
        status: "verified",
        evidence: "latest",
      },
      {
        id: "containment",
        check:
          "GET /files?path= rejects symlink/junction escapes and sibling-prefix paths with 403, serves legitimate nested paths with 200, and returns 404 JSON for missing paths",
        status: "verified",
        evidence: "latest",
      },
    ],
  });
  assert.deepEqual(
    state.criteria.map((row) => [row.id, row.status, row.evidence]),
    [
      ["missing-404", "verified", "server-check"],
      ["containment", "verified", "server-check"],
    ],
  );
});

await test("node --check is eligible evidence and latest prefers the matching syntax check", () => {
  const edit = {
    type: "message",
    message: { role: "toolResult", toolName: "edit", isError: false, toolCallId: "edit1" },
  };
  const syntaxCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "syntax-check",
          name: "bash",
          arguments: { command: "node --check src/app.js" },
        },
      ],
    },
  };
  const syntaxResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "syntax-check",
      isError: false,
      content: [],
    },
  };
  const testCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "tests-check",
          name: "bash",
          arguments: { command: "node --test tests/modal.test.mjs" },
        },
      ],
    },
  };
  const testResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "tests-check",
      isError: false,
      content: [{ type: "text", text: "tests passed" }],
    },
  };
  const state = updateTaskReadiness(
    [request, edit, syntaxCall, syntaxResult, testCall, testResult],
    {
      criteria: [
        {
          id: "syntax",
          check: "node --check src/app.js exits 0",
          status: "verified",
          evidence: "latest",
        },
        {
          id: "escape",
          check: "Escape closes the modal",
          status: "verified",
          evidence: "tests-check",
          reason: "the DOM test asserts Escape closes the modal",
        },
      ],
    },
  );
  assert.equal(state.criteria.find((row) => row.id === "syntax")?.status, "verified");
  assert.equal(state.criteria.find((row) => row.id === "syntax")?.evidence, "syntax-check");
  assert.equal(state.latestEvidence, "tests-check");
});

await test("a standalone test with one trailing exit-code report is eligible latest evidence", () => {
  const edit = {
    type: "message",
    message: { role: "toolResult", toolName: "edit", isError: false, toolCallId: "edit1" },
  };
  const check = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "tail-check",
          name: "bash",
          arguments: {
            command: 'node --test tests/cart.test.js; echo "EXIT=$LASTEXITCODE"',
          },
        },
      ],
    },
  };
  const result = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "tail-check",
      isError: false,
      content: [{ type: "text", text: "tests passed" }],
    },
  };
  const state = updateTaskReadiness([request, edit, check, result], {
    criteria: [
      {
        id: "tests",
        check: "node --test tests/cart.test.js exits 0",
        status: "verified",
        evidence: "latest",
      },
    ],
  });
  assert.equal(state.criteria[0]?.status, "verified");
  assert.equal(state.criteria[0]?.evidence, "tail-check");
  assert.equal(state.latestEvidence, "tail-check");
});

await test("an executable Node test can verify a visible runtime criterion", () => {
  const call = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "dom-test",
          name: "bash",
          arguments: { command: "node --test tests/board.test.mjs" },
        },
      ],
    },
  };
  const result = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "dom-test",
      isError: false,
      content: [{ type: "text", text: "✔ Escape closes modal and restores focus" }],
    },
  };
  const state = updateTaskReadiness([request, call, result], {
    criteria: [
      {
        id: "modal-flow",
        check: "Modal keyboard flow works without console errors",
        status: "verified",
        evidence: "dom-test",
        reason: "the Node DOM test exercises the modal flow",
      },
    ],
  });
  assert.equal(state.criteria[0]?.status, "verified");
});

await test("a visible-behavior file assertion points to executable DOM/browser verification", () => {
  assert.throws(
    () =>
      updateTaskReadiness([request, filesCall, filesResult], {
        criteria: [
          {
            id: "stage-rows",
            check: "`apps/desktop/src/x.tsx` keeps the Stage and Next rows hidden until hover",
            status: "verified",
            evidence: "files",
            reason: "the file contains the hide rule",
          },
        ],
      }),
    (error: unknown) =>
      /file assertion/i.test(String(error)) &&
      /(?:executable|DOM|browser|Playwright)/i.test(String(error)),
  );
});

await test("vague performance requests require clarification before edits", async () => {
  assert.equal(needsClarificationBeforeEdit("Приложение работает медленно. Сделай быстрее."), true);
  assert.equal(needsClarificationBeforeEdit("Make it faster"), true);
  assert.equal(
    needsClarificationBeforeEdit(
      "`summarizeOrders` тормозит на 10 000 заказов. Ускорь минимум в 5 раз, результат не меняй.",
    ),
    false,
  );
  const hooks = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  const on = (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
    const list = hooks.get(name) ?? [];
    list.push(handler);
    hooks.set(name, list);
  };
  await taskReadinessExtension({
    on,
    registerTool() {},
    appendEntry() {},
    getFlag: () => undefined,
    getAllTools: () => [],
  } as never);
  const branch = [
    {
      id: "req-vague",
      type: "message",
      message: { role: "user", content: "Приложение работает медленно. Сделай быстрее." },
    },
  ];
  const ctx = {
    model: { provider: "strata", id: "qwen4" },
    cwd: "/work",
    sessionManager: { getBranch: () => branch },
    ui: { notify() {} },
  };
  for (const handler of hooks.get("before_agent_start") ?? [])
    await handler(
      { messageType: "user", prompt: "Приложение работает медленно. Сделай быстрее." },
      ctx,
    );
  for (const handler of hooks.get("tool_call") ?? [])
    await handler({ toolName: "ask_user", input: { question: "Что именно ускорить?" } }, ctx);
  for (const handler of hooks.get("tool_call") ?? [])
    await handler({ toolName: "edit", input: { path: "src/app.js", edits: [] } }, ctx);
  const blocked = (hooks.get("tool_call") ?? [])
    .map((handler) => handler({ toolName: "edit", input: { path: "src/app.js", edits: [] } }, ctx))
    .find((result) => result && typeof result === "object" && "block" in result) as
    { block?: boolean; reason?: string } | undefined;
  assert.equal(blocked?.block, true);
  assert.match(blocked?.reason ?? "", /pending|wait for the user/i);
});

await test("source edits use the light fresh-check nudge without activating task_checklist; an explicit request activates it", async () => {
  const hooks = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  let tool: { name?: string; exposure?: string; defaultActive?: boolean } | undefined;
  let active = ["read", "edit", "bash", "tool_search"];
  const applied: string[][] = [];
  await taskReadinessExtension({
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      const list = hooks.get(name) ?? [];
      list.push(handler);
      hooks.set(name, list);
    },
    registerTool(definition: unknown) {
      tool = definition as typeof tool;
    },
    appendEntry() {},
    getFlag: () => undefined,
    getAllTools: () => (tool ? [tool] : []),
    getActiveTools: () => active,
    setActiveTools(next: string[]) {
      active = [...next];
      applied.push(active);
    },
  } as never);
  assert.equal(tool?.exposure, "deferred");
  assert.equal(tool?.defaultActive, false);
  const branch = [
    { id: "u", type: "message", message: { role: "user", content: "Fix it" } },
    {
      type: "message",
      message: { role: "toolResult", toolName: "edit", isError: false, toolCallId: "e" },
    },
    {
      type: "message",
      message: { role: "assistant", content: [{ type: "text", text: "Done." }] },
    },
  ];
  const ctx = {
    model: { provider: "strata", id: "qwen4" },
    sessionManager: { getBranch: () => branch },
  };
  const settle = () => {
    for (const handler of hooks.get("agent_before_settle") ?? [])
      return handler({ outcome: "completed", context: { canContinue: false } }, ctx);
    return undefined;
  };
  const first = settle() as { continue?: boolean; entries?: { content?: string }[] };
  assert.equal(first.continue, true);
  assert.match(first.entries?.[0]?.content ?? "", /successful check after the last edit/);
  assert.doesNotMatch(first.entries?.[0]?.content ?? "", /task_checklist/);
  assert.deepEqual(applied, [], "ordinary source edits must not activate task_checklist");
  assert.equal(settle(), undefined, "one bounded completion nudge per request");
  for (const handler of hooks.get("before_agent_start") ?? [])
    await handler(
      {
        messageType: "user",
        prompt: "Используй task_checklist для критериев приёмки",
        systemPromptOptions: { appendSystemPrompt: "" },
      },
      ctx,
    );
  assert.deepEqual(applied, [["read", "edit", "bash", "tool_search", "task_checklist"]]);
  assert.equal(active.includes("task_checklist"), true);
});

await test("failed first checklist validation persists pending criteria for an id-only retry", async () => {
  let tool:
    | {
        execute: (
          id: string,
          params: unknown,
          signal: unknown,
          update: unknown,
          ctx: unknown,
        ) => Promise<unknown>;
      }
    | undefined;
  type ReadinessEntry = {
    type: string;
    data: { criteria: { id: string; status: string; evidence?: string }[] };
  };
  const entries: { type: string; data?: unknown }[] = [];
  await taskReadinessExtension({
    on() {},
    registerTool(definition: unknown) {
      tool = definition as typeof tool;
    },
    appendEntry(type: string, data: unknown) {
      entries.push({ type, data });
    },
  } as never);
  const isReadinessEntry = (entry: { type: string; data?: unknown }): entry is ReadinessEntry =>
    entry.type === "pi-gui.readiness.v1" &&
    typeof entry.data === "object" &&
    entry.data !== null &&
    "criteria" in entry.data;
  const readinessEntries = () => entries.filter(isReadinessEntry);
  assert.ok(tool);
  const user = {
    id: "user-1",
    type: "message",
    message: { role: "user", content: "Fix syntax" },
  };
  const edit = {
    type: "message",
    message: { role: "toolResult", toolName: "edit", isError: false, toolCallId: "edit1" },
  };
  const branch: unknown[] = [user, edit];
  const ctx = { sessionManager: { getBranch: () => branch } };
  await assert.rejects(
    () =>
      tool!.execute(
        "call1",
        {
          criteria: [
            {
              id: "syntax",
              check: "node --check src/app.js exits 0",
              status: "verified",
              evidence: "missing-check",
            },
          ],
        },
        undefined,
        undefined,
        ctx,
      ),
    /not a tool call|successful check|evidence/i,
  );
  assert.equal(readinessEntries().length, 1);
  assert.equal(readinessEntries()[0]?.data.criteria[0]?.status, "pending");
  branch.push({
    type: "custom",
    customType: "pi-gui.readiness.v1",
    data: readinessEntries()[0]?.data,
  });
  branch.push({
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "syntax-check",
          name: "bash",
          arguments: { command: "node --check src/app.js" },
        },
      ],
    },
  });
  branch.push({
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "syntax-check",
      isError: false,
      content: [],
    },
  });
  await tool!.execute(
    "call2",
    { criteria: [{ id: "syntax", status: "verified", evidence: "syntax-check" }] },
    undefined,
    undefined,
    ctx,
  );
  assert.equal(readinessEntries().length, 2);
  assert.equal(readinessEntries()[1]?.data.criteria[0]?.status, "verified");
  assert.equal(readinessEntries()[1]?.data.criteria[0]?.evidence, "syntax-check");
});

await test("known verification commands can explain criterion file anchors in reason", () => {
  const request = {
    id: "typecheck-reason-request",
    type: "message",
    message: { role: "user", content: "Fix types" },
  };
  const call = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "typecheck1",
          name: "bash",
          arguments: { command: "pnpm typecheck" },
        },
      ],
    },
  };
  const result = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "typecheck1",
      isError: false,
      content: [{ type: "text", text: "tsc --noEmit" }],
    },
  };
  const state = updateTaskReadiness([request, call, result], {
    criteria: [
      {
        id: "typecheck",
        check: "pnpm typecheck exits 0 for src/create.ts, src/label.ts, src/missing.ts",
        status: "verified",
        evidence: "typecheck1",
        reason: "pnpm typecheck covers src/create.ts, src/label.ts, and src/missing.ts",
      },
    ],
  });
  assert.equal(state.criteria[0]?.status, "verified");
  const cscCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "csc1",
          name: "bash",
          arguments: { command: "csc /out:typecheck.dll Assets/Scripts/*.cs" },
        },
      ],
    },
  };
  const cscResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "csc1",
      isError: false,
      content: [{ type: "text", text: "0 errors" }],
    },
  };
  assert.throws(
    () =>
      updateTaskReadiness([request, cscCall, cscResult], {
        criteria: [
          {
            id: "input",
            check: "Active Input Handling set to Old in ProjectSettings.asset",
            status: "verified",
            evidence: "csc1",
            reason: "Covers ProjectSettings.asset activeInputHandler",
          },
        ],
      }),
    /does not mention anything this criterion is about/,
  );
});

await test("missing criterion ids are filled deterministically before validation", async () => {
  let tool:
    | {
        prepareArguments?: (args: unknown) => {
          criteria?: { id?: string; check?: string }[];
        };
      }
    | undefined;
  await taskReadinessExtension({
    on() {},
    registerTool(definition: unknown) {
      tool = definition as typeof tool;
    },
    appendEntry() {},
  } as never);
  assert.ok(tool?.prepareArguments);
  const repaired = tool.prepareArguments({
    criteria: [
      { check: "Build passes", status: "pending" },
      { id: "tests", check: "Tests pass", status: "pending" },
      { check: "Lint passes", status: "pending" },
    ],
  });
  assert.deepEqual(
    repaired.criteria?.map((row) => row.id),
    ["criterion-1", "tests", "criterion-2"],
  );
  const colliding = tool.prepareArguments({
    criteria: [
      { check: "First", status: "pending" },
      { id: "criterion-1", check: "Existing", status: "pending" },
    ],
  });
  assert.deepEqual(
    colliding.criteria?.map((row) => row.id),
    ["criterion-2", "criterion-1"],
  );
  const unchanged = { criteria: [{ id: "build", check: "Build", status: "pending" }] };
  const same = tool.prepareArguments(unchanged);
  assert.deepEqual(same.criteria, unchanged.criteria);
  const fromString = tool.prepareArguments({
    criteria: '[{"check":"Build passes","status":"pending"}]',
  });
  assert.equal(fromString.criteria?.[0]?.id, "criterion-1");
});

await test("temporary verification helper writes and cleanup do not invalidate a check", () => {
  const user = { id: "temp-request", type: "message", message: { role: "user", content: "Fix" } };
  const edit = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "edit",
      toolCallId: "edit1",
      isError: false,
      content: [],
    },
  };
  const checkCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "syntax-check",
          name: "bash",
          arguments: { command: "node --check src/app.js" },
        },
      ],
    },
  };
  const checkResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "syntax-check",
      isError: false,
      content: [],
    },
  };
  const state = updateTaskReadiness([user, edit, checkCall, checkResult], {
    criteria: [
      { id: "syntax", check: "src/app.js parses", status: "verified", evidence: "syntax-check" },
    ],
  });
  const saved = { type: "custom", customType: "pi-gui.readiness.v1", data: state };
  const tempWriteCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "tmp-write",
          name: "write",
          arguments: { path: ".tmp_verify.cjs" },
        },
      ],
    },
  };
  const tempWriteResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "write",
      toolCallId: "tmp-write",
      isError: false,
      details: { piGuiWorkspace: { changed: true, changeState: "changed" } },
      content: [],
    },
  };
  const cleanupCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "tmp-cleanup",
          name: "bash",
          arguments: {
            command: "Remove-Item -LiteralPath .tmp_verify.cjs -ErrorAction SilentlyContinue",
          },
        },
      ],
    },
  };
  const cleanupResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "tmp-cleanup",
      isError: false,
      details: { piGuiWorkspace: { changed: true, changeState: "changed" } },
      content: [],
    },
  };
  assert.equal(
    updateTaskReadiness(
      [
        user,
        edit,
        checkCall,
        checkResult,
        saved,
        tempWriteCall,
        tempWriteResult,
        cleanupCall,
        cleanupResult,
      ],
      {},
    ).criteria[0]?.status,
    "verified",
  );
  const sourceCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "remove-source",
          name: "bash",
          arguments: {
            command: "Remove-Item -LiteralPath src/app.js -ErrorAction SilentlyContinue",
          },
        },
      ],
    },
  };
  const sourceResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "remove-source",
      isError: false,
      details: { piGuiWorkspace: { changed: true, changeState: "changed" } },
      content: [],
    },
  };
  assert.equal(
    updateTaskReadiness([user, edit, checkCall, checkResult, saved, sourceCall, sourceResult], {})
      .criteria[0]?.status,
    "pending",
  );
});

await test("an executable flow reason may name criterion artifacts but a typecheck cannot", () => {
  const user = {
    id: "reason-request",
    type: "message",
    message: { role: "user", content: "Check parsing" },
  };
  const call = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "search-test",
          name: "bash",
          arguments: { command: "node test-search.mjs" },
        },
      ],
    },
  };
  const result = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "search-test",
      isError: false,
      content: [{ type: "text", text: "ALL OK" }],
    },
  };
  const state = updateTaskReadiness([user, call, result], {
    criteria: [
      {
        id: "syntax",
        check: "src/app.js parses",
        status: "verified",
        evidence: "search-test",
        reason: "node test-search.mjs executes src/app.js and asserts parsing",
      },
    ],
  });
  assert.equal(state.criteria[0]?.status, "verified");
  const cscCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "csc",
          name: "bash",
          arguments: { command: "csc /out:typecheck.dll Assets/Scripts/*.cs" },
        },
      ],
    },
  };
  const cscResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "csc",
      isError: false,
      content: [{ type: "text", text: "0 errors" }],
    },
  };
  assert.throws(
    () =>
      updateTaskReadiness([user, cscCall, cscResult], {
        criteria: [
          {
            id: "input",
            check: "Active Input Handling set to Old in ProjectSettings.asset",
            status: "verified",
            evidence: "csc",
            reason: "ProjectSettings.asset has activeInputHandler 0",
          },
        ],
      }),
    /does not mention anything this criterion is about/,
  );
});

await test("criterion ids up to 48 characters are accepted", () => {
  const state = updateTaskReadiness(
    [{ id: "id-request", type: "message", message: { role: "user", content: "Fix" } }],
    {
      criteria: [{ id: "discount-helper-extracted", check: "Helper extracted", status: "pending" }],
    },
  );
  assert.equal(state.criteria[0]?.id, "discount-helper-extracted");
  assert.throws(
    () =>
      updateTaskReadiness(
        [{ id: "id-request-2", type: "message", message: { role: "user", content: "Fix" } }],
        { criteria: [{ id: "a".repeat(49), check: "Too long", status: "pending" }] },
      ),
    /1–48|letters\/digits/,
  );
});

await test("project-wide typecheck with a coverage reason covers named source anchors", () => {
  const request = {
    id: "wide-request",
    type: "message",
    message: { role: "user", content: "Fix" },
  };
  const call = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "wide-check",
          name: "bash",
          arguments: { command: "pnpm typecheck" },
        },
      ],
    },
  };
  const result = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "wide-check",
      isError: false,
      content: [{ type: "text", text: "tsc --noEmit" }],
    },
  };
  const state = updateTaskReadiness([request, call, result], {
    criteria: [
      {
        id: "typecheck",
        check: "pnpm typecheck exits 0 after fixing src/create.ts and src/label.ts",
        status: "verified",
        evidence: "wide-check",
        reason: "whole-project typecheck compiles the edited files",
      },
    ],
  });
  assert.equal(state.criteria[0]?.status, "verified");
  assert.throws(
    () =>
      updateTaskReadiness([request, call, result], {
        criteria: [
          {
            id: "typecheck",
            check: "pnpm typecheck exits 0 after fixing src/create.ts",
            status: "verified",
            evidence: "wide-check",
          },
        ],
      }),
    /does not mention anything this criterion is about/,
  );
});

await test("checklist reads surface only matching pending evidence and status updates stay concise", async () => {
  let tool:
    | {
        execute: (
          id: string,
          params: unknown,
          signal: unknown,
          update: unknown,
          ctx: unknown,
        ) => Promise<{ content: { text: string }[] }>;
      }
    | undefined;
  const entries: { type: string; data?: unknown }[] = [];
  await taskReadinessExtension({
    on() {},
    registerTool(definition: unknown) {
      tool = definition as typeof tool;
    },
    appendEntry(type: string, data: unknown) {
      entries.push({ type, data });
    },
  } as never);
  const user = {
    id: "request-read",
    type: "message",
    message: { role: "user", content: "Fix the app" },
  };
  const call = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "check1", name: "bash", arguments: { command: "pnpm typecheck" } },
      ],
    },
  };
  const result = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "check1",
      isError: false,
      content: [{ type: "text", text: "tsc --noEmit" }],
    },
  };
  const branch: unknown[] = [
    user,
    {
      type: "message",
      message: { role: "toolResult", toolName: "edit", isError: false, toolCallId: "edit-1" },
    },
    call,
    result,
  ];
  const saved = updateTaskReadiness(branch, {
    stage: "Implement",
    criteria: [
      {
        id: "build",
        check: "src/app.ts typechecks",
        status: "pending",
        reason: "covers src/app.ts",
      },
      { id: "ui", check: "UI shows the saved grid layout", status: "pending" },
    ],
  });
  assert.deepEqual(saved.pendingEvidence, [{ criterionId: "build", evidence: "check1" }]);
  branch.push({ type: "custom", customType: "pi-gui.readiness.v1", data: saved });
  const ctx = { sessionManager: { getBranch: () => branch } };
  assert.ok(tool);
  const read = await tool.execute("read", {}, undefined, undefined, ctx);
  const readText = read.content[0]?.text ?? "";
  assert.match(readText, /build: pending/);
  assert.match(readText, /src\/app\.ts typechecks/);
  assert.match(readText, /evidence check1 matches/);
  assert.doesNotMatch(readText, /ui: pending[^\n]*evidence/);
  const before = entries.length;
  const noop = await tool.execute("noop", { stage: "Implement" }, undefined, undefined, ctx);
  const noopText = noop.content[0]?.text ?? "";
  assert.match(noopText, /Summary: 0\/2 verified \(unchanged; no state write\)/);
  assert.doesNotMatch(noopText, /src\/app\.ts typechecks/);
  assert.equal(entries.length, before, "no-op write must not append state");
  const updated = await tool.execute(
    "block",
    { criteria: [{ id: "build", status: "blocked", reason: "waiting for API" }] },
    undefined,
    undefined,
    ctx,
  );
  const updatedText = updated.content[0]?.text ?? "";
  assert.match(updatedText, /build: blocked \(waiting for API\)/);
  assert.doesNotMatch(updatedText, /src\/app\.ts typechecks/);
  assert.equal(entries.length, before + 2, "a changed write appends state and card");
});

await test("documentation edits preserve code evidence unless the check covers that document", () => {
  const user = {
    id: "docs-request",
    type: "message",
    message: { role: "user", content: "Fix and document the app" },
  };
  const editCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "edit-code", name: "edit", arguments: { path: "src/app.js" } },
      ],
    },
  };
  const editResult = {
    type: "message",
    message: { role: "toolResult", toolName: "edit", toolCallId: "edit-code", isError: false },
  };
  const checkCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "syntax",
          name: "bash",
          arguments: { command: "node --check src/app.js" },
        },
      ],
    },
  };
  const checkResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "syntax",
      isError: false,
      content: [{ type: "text", text: "syntax OK" }],
    },
  };
  const update = {
    criteria: [
      { id: "syntax", check: "src/app.js parses", status: "verified", evidence: "syntax" },
    ],
  };
  const base = [user, editCall, editResult, checkCall, checkResult];
  const state = updateTaskReadiness(base, update);
  assert.equal(state.criteria[0]?.status, "verified");
  const saved = { type: "custom", customType: "pi-gui.readiness.v1", data: state };
  const docCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "docs-edit", name: "edit", arguments: { path: "README.md" } },
      ],
    },
  };
  const docResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "edit",
      toolCallId: "docs-edit",
      isError: false,
      details: { piGuiWorkspace: { changed: true, changeState: "changed" } },
    },
  };
  assert.equal(
    updateTaskReadiness([...base, saved, docCall, docResult], {}).criteria[0]?.status,
    "verified",
    "README edit is outside node --check src/app.js coverage",
  );
  const otherCall = {
    ...editCall,
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "edit-other", name: "edit", arguments: { path: "src/other.js" } },
      ],
    },
  };
  const otherResult = {
    ...editResult,
    message: { ...editResult.message, toolCallId: "edit-other" },
  };
  assert.equal(
    updateTaskReadiness([...base, saved, docCall, docResult, otherCall, otherResult], {})
      .criteria[0]?.status,
    "verified",
    "unrelated source file is outside explicit check coverage",
  );
  const coveredCall = {
    ...editCall,
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "edit-covered", name: "edit", arguments: { path: "src/app.js" } },
      ],
    },
  };
  const coveredResult = {
    ...editResult,
    message: { ...editResult.message, toolCallId: "edit-covered" },
  };
  assert.throws(
    () =>
      updateTaskReadiness([...base, saved, docCall, docResult, coveredCall, coveredResult], update),
    /ran before the last code change|after the last edit/,
  );

  const readmeCheckCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "readme-check",
          name: "project_verify",
          arguments: { check: "files", files: [{ path: "README.md" }] },
        },
      ],
    },
  };
  const readmeCheckResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "project_verify",
      toolCallId: "readme-check",
      isError: false,
      details: { verification: { success: true, check: "files" } },
      content: [{ type: "text", text: "README.md verified" }],
    },
  };
  const readmeState = updateTaskReadiness([user, readmeCheckCall, readmeCheckResult], {
    criteria: [
      {
        id: "readme",
        check: "README.md documents the API",
        status: "verified",
        evidence: "readme-check",
      },
    ],
  });
  const readmeSaved = { type: "custom", customType: "pi-gui.readiness.v1", data: readmeState };
  const laterDoc = {
    ...docCall,
    message: {
      ...docCall.message,
      content: [{ ...docCall.message.content[0], id: "readme-edit" }],
    },
  };
  const laterDocResult = {
    ...docResult,
    message: { ...docResult.message, toolCallId: "readme-edit" },
  };
  assert.equal(
    updateTaskReadiness(
      [user, readmeCheckCall, readmeCheckResult, readmeSaved, laterDoc, laterDocResult],
      {},
    ).criteria[0]?.status,
    "pending",
    "a check covering README.md must be invalidated by a README.md edit",
  );
});

await test("an absolute Windows temp DOM stub check is eligible latest evidence", () => {
  const user = {
    id: "t07-request",
    type: "message",
    message: { role: "user", content: "Add pagination" },
  };
  const editCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "edit-app", name: "edit", arguments: { path: "src/app.js" } },
      ],
    },
  };
  const editResult = {
    type: "message",
    message: { role: "toolResult", toolName: "edit", toolCallId: "edit-app", isError: false },
  };
  const stubCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "write-stub",
          name: "write",
          arguments: {
            path: "C:\\Users\\Idel\\AppData\\Local\\Temp\\pi-gui-eval\\pagi-stub.js",
            content: "// DOM stub",
          },
        },
      ],
    },
  };
  const stubWriteResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "write",
      toolCallId: "write-stub",
      isError: false,
      details: { piGuiWorkspace: { changed: true, changeState: "changed" } },
    },
  };
  const runCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "stub-check",
          name: "bash",
          arguments: {
            command:
              "node C:\\Users\\Idel\\AppData\\Local\\Temp\\pi-gui-eval\\pagi-stub.js C:\\work\\src\\app.js",
          },
        },
      ],
    },
  };
  const runResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "stub-check",
      isError: false,
      details: { piGuiWorkspace: { changed: false, changeState: "unchanged" } },
      content: [
        {
          type: "text",
          text: "PASS: initial: 10 cards PASS: initial: counter 1 / 3 PASS: initial: pagination visible PASS: initial: prev disabled PASS: initial: next enabled PASS: after next: page 2 PASS: after next: prev enabled PASS: after next: still 10 cards PASS: after next: page 3 PASS: after next: next disabled PASS: filter change: page reset to 1 PASS: filter change: prev disabled PASS: filter change: 10 cards PASS: done filter: pagination hidden PASS: done filter: counter 1 / 1 ALL_OK",
        },
      ],
    },
  };
  const state = updateTaskReadiness(
    [user, editCall, editResult, stubCall, stubWriteResult, runCall, runResult],
    {
      criteria: [
        {
          id: "pagination",
          check:
            "List shows 10 cards per page with 'N / M' counter; prev/next move pages and are disabled at edges",
          status: "verified",
          evidence: "latest",
        },
        {
          id: "filter-reset",
          check: "Changing filter (#filter) resets page to 1 before render",
          status: "verified",
          evidence: "latest",
        },
      ],
    },
  );
  assert.equal(state.criteria[0]?.status, "verified");
  assert.equal(state.criteria[0]?.evidence, "stub-check");
  assert.equal(state.criteria[1]?.status, "verified");
  assert.equal(state.criteria[1]?.evidence, "stub-check");
});

await test("a matching Russian reason verifies an English test result across word forms", () => {
  const user = {
    id: "t13-request",
    type: "message",
    message: { role: "user", content: "Add search and keep pagination" },
  };
  const call = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "search-test",
          name: "bash",
          arguments: { command: "node --test --test-isolation=none tests/search.test.js" },
        },
      ],
    },
  };
  const result = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "search-test",
      isError: false,
      content: [
        {
          type: "text",
          text: "✔ initial render shows all 25 tasks and leaves pagination untouched 1 pass 0 fail",
        },
      ],
    },
  };
  const row = {
    id: "pagination-untouched",
    check: "Пагинация не сломана (полный список на странице 1, подпись '1 / 1')",
    status: "verified",
    evidence: "search-test",
    reason:
      "Тест 'initial render shows all 25 tasks and leaves pagination untouched' фиксирует поведение пагинации",
  };
  assert.equal(
    updateTaskReadiness([user, call, result], { criteria: [row] }).criteria[0]?.status,
    "verified",
  );
  assert.throws(
    () =>
      updateTaskReadiness([user, call, result], {
        criteria: [{ ...row, id: "pagination-other", reason: "Тест проверяет поиск" }],
      }),
    /EVIDENCE_RELEVANCE/,
  );
});

await test("a rejected checklist batch reports every invalid criterion without applying valid rows", () => {
  const user = {
    id: "batch-request",
    type: "message",
    message: { role: "user", content: "Fix and check" },
  };
  const pending = updateTaskReadiness([user], {
    criteria: [
      { id: "rename", check: "Rename complete", status: "pending" },
      { id: "types", check: "Types pass", status: "pending" },
      { id: "syntax", check: "src/app.js parses", status: "pending" },
    ],
  });
  const saved = { type: "custom", customType: "pi-gui.readiness.v1", data: pending };
  const syntaxCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "syntax",
          name: "bash",
          arguments: { command: "node --check src/app.js" },
        },
      ],
    },
  };
  const syntaxResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "syntax",
      isError: false,
      details: { piGuiWorkspace: { changed: false, changeState: "unchanged" } },
      content: [{ type: "text", text: "syntax OK" }],
    },
  };
  const compoundCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "compound",
          name: "bash",
          arguments: { command: 'node -e "console.log(1)"; npm run build' },
        },
      ],
    },
  };
  const compoundResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "compound",
      isError: false,
      details: { piGuiWorkspace: { changed: false, changeState: "unchanged" } },
      content: [{ type: "text", text: "build ok" }],
    },
  };
  const branch = [user, saved, syntaxCall, syntaxResult, compoundCall, compoundResult];
  let message = "";
  assert.throws(
    () =>
      updateTaskReadiness(branch, {
        criteria: [
          { id: "rename", status: "verified", evidence: "missing-call" },
          { id: "types", status: "verified", evidence: "compound" },
          { id: "syntax", status: "verified", evidence: "syntax" },
        ],
      }),
    (error: Error) => {
      message = error.message;
      return true;
    },
  );
  assert.match(message, /\[UNKNOWN_ID\][\s\S]*Criterion "rename"/);
  assert.match(message, /\[NON_STANDALONE\][\s\S]*Criterion "types"/);
  assert.match(message, /Run "npm run build" as its own standalone call/);
  assert.doesNotMatch(message, /Criterion "syntax"/);
  const unchanged = updateTaskReadiness(branch, {});
  assert.ok(unchanged.criteria.every((row) => row.status === "pending"));
});

await test("a temp helper cleanup with the checked workspace fingerprint keeps evidence fresh", () => {
  const user = {
    id: "fingerprint-request",
    type: "message",
    message: { role: "user", content: "Add search" },
  };
  const editCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "edit-app", name: "edit", arguments: { path: "src/app.js" } },
      ],
    },
  };
  const editResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "edit",
      toolCallId: "edit-app",
      isError: false,
      details: {
        piGuiWorkspace: { changed: true, changeState: "changed", fingerprint: "fingerprint-a" },
      },
    },
  };
  const checkCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "syntax-check",
          name: "bash",
          arguments: { command: "node --check src/app.js" },
        },
      ],
    },
  };
  const checkResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "syntax-check",
      isError: false,
      details: {
        piGuiWorkspace: {
          changed: false,
          changeState: "unchanged",
          fingerprint: "fingerprint-a",
        },
      },
      content: [{ type: "text", text: "syntax OK" }],
    },
  };
  const base = [user, editCall, editResult, checkCall, checkResult];
  const state = updateTaskReadiness(base, {
    criteria: [
      { id: "syntax", check: "src/app.js parses", status: "verified", evidence: "syntax-check" },
    ],
  });
  const saved = { type: "custom", customType: "pi-gui.readiness.v1", data: state };
  const cleanupCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "cleanup",
          name: "bash",
          arguments: {
            command:
              'node .tmp-search-test.mjs; Write-Output "EXIT=$LASTEXITCODE"; Remove-Item .tmp-search-test.mjs',
          },
        },
      ],
    },
  };
  const cleanupResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "cleanup",
      isError: false,
      details: {
        piGuiWorkspace: { changed: true, changeState: "changed", fingerprint: "fingerprint-a" },
      },
      content: [{ type: "text", text: "ALL_OK\nEXIT=0" }],
    },
  };
  assert.equal(
    updateTaskReadiness([...base, saved, cleanupCall, cleanupResult], {}).criteria[0]?.status,
    "verified",
  );
  const mutateCall = {
    ...cleanupCall,
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "mutate",
          name: "bash",
          arguments: { command: "Set-Content -Path src/app.js -Value changed" },
        },
      ],
    },
  };
  const mutateResult = {
    ...cleanupResult,
    message: {
      ...cleanupResult.message,
      toolCallId: "mutate",
      details: {
        piGuiWorkspace: { changed: true, changeState: "changed", fingerprint: "fingerprint-b" },
      },
      content: [{ type: "text", text: "" }],
    },
  };
  assert.equal(
    updateTaskReadiness([...base, saved, cleanupCall, cleanupResult, mutateCall, mutateResult], {})
      .criteria[0]?.status,
    "pending",
  );
});

await test("checklist refusal names the needed check type and criterion target", () => {
  const request = {
    id: "hint-request",
    type: "message",
    message: { role: "user", content: "Fix layout and tests" },
  };
  assert.throws(
    () =>
      updateTaskReadiness([request], {
        criteria: [
          {
            id: "footer",
            check: "Card layout: footer does not overlap a long title in src/styles.css",
            status: "verified",
            evidence: "latest",
          },
        ],
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Needed check type: visible behavior/i);
      assert.match(error.message, /browser\/GUI/);
      assert.match(error.message, /src\/styles\.css/);
      assert.match(error.message, /static file checks cannot prove visible behavior/i);
      return true;
    },
  );
  assert.throws(
    () =>
      updateTaskReadiness([request], {
        criteria: [
          {
            id: "tests",
            check: "node --test passes",
            status: "verified",
            evidence: "latest",
          },
        ],
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Needed check type: test/i);
      assert.match(error.message, /standalone test command/i);
      return true;
    },
  );
});

await test("relevance refusal names the matching eligible check directly", () => {
  const user = {
    id: "relevance-direct",
    type: "message",
    message: { role: "user", content: "Fix race" },
  };
  const edit = {
    type: "message",
    message: { role: "toolResult", toolName: "edit", isError: false, toolCallId: "edit" },
  };
  const testCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "race-test",
          name: "bash",
          arguments: { command: "node --test tests/filter-race.test.js" },
        },
      ],
    },
  };
  const testResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "race-test",
      isError: false,
      details: { piGuiWorkspace: { changed: false, changeState: "unchanged" } },
      content: [{ type: "text", text: "regression test passes 2/2" }],
    },
  };
  const probeCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "probe",
          name: "bash",
          arguments: { command: "node tmp-race-probe.js" },
        },
      ],
    },
  };
  const probeResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "probe",
      isError: false,
      details: { piGuiWorkspace: { changed: false, changeState: "unchanged" } },
      content: [{ type: "text", text: "stale done rendered (bug present): true" }],
    },
  };
  assert.throws(
    () =>
      updateTaskReadiness([user, edit, testCall, testResult, probeCall, probeResult], {
        criteria: [
          {
            id: "regression_test",
            check: "Regression test fails on the original buggy logic and passes on the fix",
            status: "verified",
            evidence: "probe",
          },
        ],
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /\[EVIDENCE_RELEVANCE\]/);
      assert.match(error.message, /Use evidence "race-test" directly/);
      return true;
    },
  );
});

await test("missing evidence names one exact check or the missing schema field", () => {
  const request = {
    id: "one-check-request",
    type: "message",
    message: { role: "user", content: "Verify syntax and catalog styles" },
  };
  assert.throws(
    () =>
      updateTaskReadiness([request], {
        criteria: [
          {
            id: "syntax",
            check: "node --check src/app.js exits 0",
            status: "verified",
            evidence: "latest",
          },
        ],
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Needed check: run "node --check src\/app\.js"/);
      assert.match(error.message, /as its own standalone call/);
      return true;
    },
  );
  assert.throws(
    () =>
      updateTaskReadiness([request], {
        criteria: [
          {
            id: "footer",
            check: "src/styles.css: .card__footer is static with margin-top:auto",
            status: "verified",
            evidence: "latest",
          },
        ],
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Needed check: run one standalone read-only custom Node check/);
      assert.match(error.message, /reads src\/styles\.css/);
      return true;
    },
  );
  assert.throws(
    () =>
      updateTaskReadiness([request], {
        criteria: [{ id: "search", status: "verified", evidence: "call_real", reason: "DOM" }],
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /\[SCHEMA\] Criterion "search": missing check/);
      assert.match(error.message, /Include check \(1–180 characters\)/);
      return true;
    },
  );
});

await test("a successful ask_user pauses every tool until the next user message", async () => {
  const hooks = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  const on = (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
    const list = hooks.get(name) ?? [];
    list.push(handler);
    hooks.set(name, list);
  };
  await taskReadinessExtension({
    on,
    registerTool() {},
    appendEntry() {},
    getFlag: () => undefined,
    getAllTools: () => [],
  } as never);
  const branch = [
    {
      id: "req-pause",
      type: "message",
      message: { role: "user", content: "Сделай кнопку «Удалить» красной." },
    },
  ];
  const ctx = {
    model: { provider: "strata", id: "qwen4" },
    cwd: "/work",
    sessionManager: { getBranch: () => branch },
    ui: { notify() {} },
  };
  const fire = async (name: string, event: unknown) => {
    let result: unknown;
    for (const handler of hooks.get(name) ?? []) {
      const next = await handler(event, ctx);
      if (next && typeof next === "object" && "block" in next && next.block) return next;
      if (next !== undefined) result = next;
    }
    return result;
  };
  await fire("before_agent_start", {
    messageType: "user",
    prompt: "Сделай кнопку «Удалить» красной.",
  });
  await fire("tool_result", {
    toolName: "ask_user",
    isError: false,
    content: [{ type: "text", text: "The question is shown to the user." }],
  });
  for (const toolName of ["edit", "write", "bash", "read", "ask_user"]) {
    const blocked = (await fire("tool_call", {
      toolName,
      toolCallId: `after-ask-${toolName}`,
      input: { path: "src/button.ts" },
    })) as { block?: boolean; terminate?: boolean; reason?: string } | undefined;
    assert.equal(blocked?.block, true, toolName);
    assert.equal(blocked?.terminate, true, toolName);
    assert.match(blocked?.reason ?? "", /waiting for the user's answer/i);
  }
  await fire("before_agent_start", { messageType: "custom", prompt: "" });
  assert.equal(
    (
      (await fire("tool_call", { toolName: "edit", toolCallId: "custom-edit" })) as {
        block?: boolean;
      }
    )?.block,
    true,
    "goal/custom continuation cannot edit while the question is unanswered",
  );
  await fire("before_agent_start", { messageType: "user", prompt: "Оставь серой" });
  assert.equal(
    await fire("tool_call", {
      toolName: "edit",
      toolCallId: "after-answer",
      input: { path: "src/button.ts", edits: [] },
    }),
    undefined,
  );
});

await test("T11 compound DOM probe with exit report and temp cleanup verifies evidence", () => {
  const user = {
    id: "t11-request",
    type: "message",
    message: { role: "user", content: "Add modal focus trap" },
  };
  const editCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "edit-app", name: "edit", arguments: { path: "src/app.js" } },
      ],
    },
  };
  const editResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "edit",
      toolCallId: "edit-app",
      isError: false,
      content: [],
    },
  };
  const stubCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "write-stub",
          name: "write",
          arguments: {
            path: ".modal-check.mjs",
            content:
              "// checks Escape closes modal and focus restored to opener via window.__boardDiagnostics",
          },
        },
      ],
    },
  };
  const stubResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "write",
      toolCallId: "write-stub",
      isError: false,
      details: { piGuiWorkspace: { changed: true, changeState: "changed" } },
      content: [],
    },
  };
  const probeCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "modal-check",
          name: "bash",
          arguments: {
            command:
              "node .modal-check.mjs; echo \"EXIT=$LASTEXITCODE\"; Remove-Item -LiteralPath (Join-Path $PWD '.modal-check.mjs') -Force",
          },
        },
      ],
    },
  };
  const probeResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "modal-check",
      isError: false,
      details: {
        piGuiWorkspace: { changed: true, changeState: "changed", fingerprint: "fp-after" },
      },
      content: [
        {
          type: "text",
          text: "ok: modal opens ok: Escape closes modal ok: focus restored to opener EXIT=0",
        },
      ],
    },
  };
  const state = updateTaskReadiness(
    [user, editCall, editResult, stubCall, stubResult, probeCall, probeResult],
    {
      criteria: [
        {
          id: "modal-escape-restore",
          check: "Escape closes the modal and restores focus to the element that opened it",
          status: "verified",
          evidence: "latest",
          reason:
            "Custom DOM-stub run (node .modal-check.mjs) exercised src/app.js modal open/Escape/close paths directly",
        },
      ],
    },
  );
  assert.equal(state.criteria[0]?.status, "verified");
  assert.equal(state.criteria[0]?.evidence, "modal-check");
});

await test("T16 guarded probe and temp cleanup verify evidence with helper-script relevance", () => {
  const user = {
    id: "t16-request",
    type: "message",
    message: { role: "user", content: "Fix panel leak" },
  };
  const editCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "edit-app", name: "edit", arguments: { path: "src/app.js" } },
      ],
    },
  };
  const editResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "edit",
      toolCallId: "edit-app",
      isError: false,
      content: [],
    },
  };
  const helperCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "write-leak",
          name: "write",
          arguments: {
            path: "leak-check.js",
            content:
              "// global.window.__boardDiagnostics; open/close uses showModal and hideModal 20 cycles; checks timers/listeners 0",
          },
        },
      ],
    },
  };
  const helperResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "write",
      toolCallId: "write-leak",
      isError: false,
      details: { piGuiWorkspace: { changed: true, changeState: "changed" } },
      content: [],
    },
  };
  const leakCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "leak-check",
          name: "bash",
          arguments: {
            command:
              "node leak-check.js; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; Remove-Item -LiteralPath (Join-Path $PWD 'leak-check.js')",
          },
        },
      ],
    },
  };
  const leakResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "leak-check",
      isError: false,
      details: {
        piGuiWorkspace: { changed: true, changeState: "changed", fingerprint: "fp-leak" },
      },
      content: [
        {
          type: "text",
          text: 'before: {"timers":0,"listeners":0} activeListeners: 0 activeTimers: 0 after 20 open/close: {"timers":0,"listeners":0} activeListeners: 0 activeTimers: 0 PASS',
        },
      ],
    },
  };
  const syntaxCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "syntax",
          name: "bash",
          arguments: {
            command: "node --check src/app.js; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
          },
        },
      ],
    },
  };
  const syntaxResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "syntax",
      isError: false,
      details: {
        piGuiWorkspace: { changed: false, changeState: "unchanged", fingerprint: "fp-leak" },
      },
      content: [{ type: "text", text: "" }],
    },
  };
  assert.throws(
    () =>
      updateTaskReadiness(
        [user, editCall, editResult, helperCall, helperResult, leakCall, leakResult],
        {
          criteria: [
            {
              id: "syntax",
              check: "node --check src/app.js exits 0",
              status: "verified",
              evidence: "latest",
            },
          ],
        },
      ),
    /EVIDENCE_STALE|NO_EVIDENCE|No matching eligible check/,
  );
  const state = updateTaskReadiness(
    [
      user,
      editCall,
      editResult,
      helperCall,
      helperResult,
      leakCall,
      leakResult,
      syntaxCall,
      syntaxResult,
    ],
    {
      criteria: [
        {
          id: "syntax",
          check: "node --check src/app.js exits 0",
          status: "verified",
          evidence: "syntax",
        },
        {
          id: "leak-free",
          check:
            "Stub harness: 20 showModal/hideModal cycles leave window.__boardDiagnostics timers=0 listeners=0 and no active timers/listeners",
          status: "verified",
          evidence: "latest",
          reason:
            "Dependency-free node stub re-run after final edit printed PASS with diag timers 0 and listeners 0; harness file deleted afterwards",
        },
      ],
    },
  );
  assert.equal(state.criteria[0]?.status, "verified");
  assert.equal(state.criteria[1]?.status, "verified");
  assert.equal(state.criteria[1]?.evidence, "leak-check");
});

await test("T07 conditional temp cleanup does not stale evidence", () => {
  const user = {
    id: "t07-request",
    type: "message",
    message: { role: "user", content: "Add pagination" },
  };
  const editCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "edit-app", name: "edit", arguments: { path: "src/app.js" } },
      ],
    },
  };
  const editResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "edit",
      toolCallId: "edit-app",
      isError: false,
      content: [],
    },
  };
  const checkCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "tmp-check",
          name: "bash",
          arguments: { command: 'node test-pagination.tmp.mjs; Write-Output "EXIT=$LASTEXITCODE"' },
        },
      ],
    },
  };
  const checkResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "tmp-check",
      isError: false,
      details: {
        piGuiWorkspace: { changed: false, changeState: "unchanged", fingerprint: "fp-a" },
      },
      content: [{ type: "text", text: "PASS: pagination resets after filter change ALL OK" }],
    },
  };
  const state = updateTaskReadiness([user, editCall, editResult, checkCall, checkResult], {
    criteria: [
      {
        id: "pagination",
        check: "Pagination resets to page 1 after filter change",
        status: "verified",
        evidence: "tmp-check",
        reason: "DOM stub asserts pagination resets after filter change",
      },
    ],
  });
  assert.equal(state.criteria[0]?.status, "verified");
  const cleanupCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "cleanup",
          name: "bash",
          arguments: {
            command:
              "Remove-Item -LiteralPath (Join-Path $PWD.ProviderPath 'test-pagination.tmp.mjs'); if (-not (Test-Path test-pagination.tmp.mjs)) { Write-Output \"cleaned\" }",
          },
        },
      ],
    },
  };
  const cleanupResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "cleanup",
      isError: false,
      details: { piGuiWorkspace: { changed: true, changeState: "changed", fingerprint: "fp-b" } },
      content: [{ type: "text", text: "cleaned" }],
    },
  };
  const buildStateCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [{ type: "toolCall", id: "build-state", name: "build_state", arguments: {} }],
    },
  };
  const buildStateResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "build_state",
      toolCallId: "build-state",
      isError: false,
      content: [{ type: "text", text: "Build serving this chat: unknown" }],
    },
  };
  const saved = { type: "custom", customType: "pi-gui.readiness.v1", data: state };
  assert.equal(
    updateTaskReadiness(
      [
        user,
        editCall,
        editResult,
        checkCall,
        checkResult,
        saved,
        cleanupCall,
        cleanupResult,
        buildStateCall,
        buildStateResult,
      ],
      {},
    ).criteria[0]?.status,
    "verified",
  );
});

await test("T08 project-wide typecheck rejection names the required reason; unrelated test is still rejected", () => {
  const user = {
    id: "t08-request",
    type: "message",
    message: { role: "user", content: "Fix types" },
  };
  const typeCheckCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "typecheck",
          name: "bash",
          arguments: { command: "pnpm typecheck" },
        },
      ],
    },
  };
  const typeCheckResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "typecheck",
      isError: false,
      content: [{ type: "text", text: "tsc --noEmit" }],
    },
  };
  assert.throws(
    () =>
      updateTaskReadiness([user, typeCheckCall, typeCheckResult], {
        criteria: [
          {
            id: "typecheck",
            check: "pnpm typecheck exits 0 (fixes in src/create.ts, src/label.ts, src/missing.ts)",
            status: "verified",
            evidence: "typecheck",
          },
        ],
      }),
    /EVIDENCE_RELEVANCE[\s\S]*Add reason naming that coverage, for example: "pnpm typecheck covers src\/create\.ts, src\/label\.ts, src\/missing\.ts"/,
  );
  const state = updateTaskReadiness([user, typeCheckCall, typeCheckResult], {
    criteria: [
      {
        id: "typecheck",
        check: "pnpm typecheck exits 0 (fixes in src/create.ts, src/label.ts, src/missing.ts)",
        status: "verified",
        evidence: "typecheck",
        reason: "pnpm typecheck covers src/create.ts, src/label.ts, src/missing.ts",
      },
    ],
  });
  assert.equal(state.criteria[0]?.status, "verified");
  const testCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "tests", name: "bash", arguments: { command: "pnpm test" } },
      ],
    },
  };
  const testResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "tests",
      isError: false,
      content: [{ type: "text", text: "1 pass" }],
    },
  };
  assert.throws(
    () =>
      updateTaskReadiness([user, testCall, testResult], {
        criteria: [
          { id: "modal", check: "Modal focus trap works", status: "verified", evidence: "tests" },
        ],
      }),
    /EVIDENCE_RELEVANCE|does not mention/,
  );
});

await test("T13 guarded chain with quoted absolute probe verifies after final edit", () => {
  const user = {
    id: "t13-request",
    type: "message",
    message: { role: "user", content: "Add search" },
  };
  const editCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "edit-app", name: "edit", arguments: { path: "src/app.js" } },
      ],
    },
  };
  const editResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "edit",
      toolCallId: "edit-app",
      isError: false,
      content: [],
    },
  };
  const probePath =
    "C:\\Users\\Idel\\AppData\\Local\\Temp\\pi-gui-eval\\scratchpad\\search-test.mjs";
  const writeCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "write-probe",
          name: "write",
          arguments: {
            path: probePath,
            content:
              "// asserts debounce 200ms, mark highlighting, empty state and escaped HTML on src/app.js",
          },
        },
      ],
    },
  };
  const writeResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "write",
      toolCallId: "write-probe",
      isError: false,
      content: [],
    },
  };
  const chainCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "chain",
          name: "bash",
          arguments: {
            command: `node --check src/app.js; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; node "${probePath}"`,
          },
        },
      ],
    },
  };
  const chainResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "chain",
      isError: false,
      details: {
        piGuiWorkspace: { changed: false, changeState: "unchanged", fingerprint: "fp-chain" },
      },
      content: [
        {
          type: "text",
          text: "PASS: no render before 200ms debounce; matches highlighted with <mark>; HTML escaped; empty state shown",
        },
      ],
    },
  };
  const state = updateTaskReadiness(
    [user, editCall, editResult, writeCall, writeResult, chainCall, chainResult],
    {
      criteria: [
        {
          id: "search_debounce_200ms",
          check: "Search input applies query only once after 200ms (rapid typing uses last value)",
          status: "verified",
          evidence: "chain",
          reason:
            "Stub-DOM test loaded actual src/app.js and asserted no render before 200ms + single application of last value",
        },
      ],
    },
  );
  assert.equal(state.criteria[0]?.status, "verified");
  assert.equal(state.criteria[0]?.evidence, "chain");
});
