import type { CuaBatchStep, CuaBatchStepExpectation } from "@kmcode/cua-core";
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as CuaService from "../../../cua/CuaService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { type CuaBatchStepInput, CuaToolkit } from "./tools.ts";

function toStepExpectation(
  expect: CuaBatchStepInput["expect"],
): CuaBatchStepExpectation | undefined {
  if (expect === undefined) return undefined;
  const element =
    expect.elementRef !== undefined
      ? {
          ref: expect.elementRef,
          ...(expect.elementRole !== undefined ? { role: expect.elementRole } : {}),
          ...(expect.elementName !== undefined ? { normalizedName: expect.elementName } : {}),
          ...(expect.elementEnabled !== undefined ? { enabled: expect.elementEnabled } : {}),
        }
      : undefined;
  return {
    ...(expect.rootId !== undefined ? { rootId: expect.rootId } : {}),
    ...(expect.controlGeneration !== undefined
      ? { controlGeneration: expect.controlGeneration }
      : {}),
    ...(expect.observationRevision !== undefined
      ? { observationRevision: expect.observationRevision }
      : {}),
    ...(expect.urlIncludes !== undefined ? { urlIncludes: expect.urlIncludes } : {}),
    ...(element !== undefined ? { element } : {}),
  };
}

function decodeBatchStep(
  raw: CuaBatchStepInput,
  index: number,
):
  | { readonly ok: true; readonly step: CuaBatchStep }
  | { readonly ok: false; readonly message: string } {
  const expect = toStepExpectation(raw.expect);
  const base = {
    ...(raw.stepId !== undefined ? { stepId: raw.stepId } : {}),
    ...(raw.label !== undefined ? { label: raw.label } : {}),
    ...(expect !== undefined ? { expect } : {}),
  };

  switch (raw.kind) {
    case "click":
      return {
        ok: true,
        step: {
          ...base,
          kind: "click",
          ...(raw.ref !== undefined ? { ref: raw.ref } : {}),
          ...(raw.x !== undefined && raw.y !== undefined ? { point: { x: raw.x, y: raw.y } } : {}),
          ...(raw.pointUnit !== undefined ? { pointUnit: raw.pointUnit } : {}),
          ...(raw.button !== undefined ? { button: raw.button } : {}),
          ...(raw.clickCount !== undefined ? { clickCount: raw.clickCount } : {}),
          ...(raw.modifiers !== undefined ? { modifiers: raw.modifiers } : {}),
        },
      };
    case "type":
      if (raw.text === undefined) {
        return { ok: false, message: `Step ${index} (type) requires "text".` };
      }
      return {
        ok: true,
        step: {
          ...base,
          kind: "type",
          text: raw.text,
          ...(raw.ref !== undefined ? { ref: raw.ref } : {}),
          ...(raw.clearFirst !== undefined ? { clearFirst: raw.clearFirst } : {}),
          ...(raw.submit !== undefined ? { submit: raw.submit } : {}),
        },
      };
    case "setValue":
      if (raw.ref === undefined || raw.value === undefined) {
        return { ok: false, message: `Step ${index} (setValue) requires "ref" and "value".` };
      }
      return {
        ok: true,
        step: {
          ...base,
          kind: "setValue",
          ref: raw.ref,
          value: raw.value,
        },
      };
    case "press":
      if (raw.key === undefined) {
        return { ok: false, message: `Step ${index} (press) requires "key".` };
      }
      return {
        ok: true,
        step: {
          ...base,
          kind: "press",
          key: raw.key,
          ...(raw.modifiers !== undefined ? { modifiers: raw.modifiers } : {}),
          ...(raw.ref !== undefined ? { ref: raw.ref } : {}),
        },
      };
    case "scroll":
      return {
        ok: true,
        step: {
          ...base,
          kind: "scroll",
          ...(raw.deltaX !== undefined ? { deltaX: raw.deltaX } : {}),
          ...(raw.deltaY !== undefined ? { deltaY: raw.deltaY } : {}),
          ...(raw.ref !== undefined ? { ref: raw.ref } : {}),
          ...(raw.x !== undefined && raw.y !== undefined ? { point: { x: raw.x, y: raw.y } } : {}),
        },
      };
    case "drag":
      return {
        ok: true,
        step: {
          ...base,
          kind: "drag",
          ...(raw.fromRef !== undefined ? { fromRef: raw.fromRef } : {}),
          ...(raw.toRef !== undefined ? { toRef: raw.toRef } : {}),
          ...(raw.fromX !== undefined && raw.fromY !== undefined
            ? { fromPoint: { x: raw.fromX, y: raw.fromY } }
            : {}),
          ...(raw.toX !== undefined && raw.toY !== undefined
            ? { toPoint: { x: raw.toX, y: raw.toY } }
            : {}),
          ...(raw.pointUnit !== undefined ? { pointUnit: raw.pointUnit } : {}),
        },
      };
    case "invokeMenu":
      if (raw.path === undefined || raw.path.length === 0) {
        return { ok: false, message: `Step ${index} (invokeMenu) requires non-empty "path".` };
      }
      return {
        ok: true,
        step: {
          ...base,
          kind: "invokeMenu",
          path: raw.path,
        },
      };
    case "select":
      if (raw.ref === undefined || raw.values === undefined) {
        return { ok: false, message: `Step ${index} (select) requires "ref" and "values".` };
      }
      return {
        ok: true,
        step: {
          ...base,
          kind: "select",
          ref: raw.ref,
          values: raw.values,
        },
      };
    case "wait":
      return {
        ok: true,
        step: {
          ...base,
          kind: "wait",
          ...(raw.waitForText !== undefined ? { waitForText: raw.waitForText } : {}),
          ...(raw.waitForGoneText !== undefined ? { waitForGoneText: raw.waitForGoneText } : {}),
          ...(raw.timeoutMs !== undefined ? { timeoutMs: raw.timeoutMs } : {}),
          ...(raw.quietWindowMs !== undefined ? { quietWindowMs: raw.quietWindowMs } : {}),
        },
      };
    case "observe":
      return {
        ok: true,
        step: {
          ...base,
          kind: "observe",
          ...(raw.includeScreenshot !== undefined
            ? { includeScreenshot: raw.includeScreenshot }
            : {}),
          ...(raw.includeAccessibilityTree !== undefined
            ? { includeAccessibilityTree: raw.includeAccessibilityTree }
            : {}),
        },
      };
    case "fillSecretRef":
      if (raw.ref === undefined || raw.secretRef === undefined) {
        return {
          ok: false,
          message: `Step ${index} (fillSecretRef) requires "ref" and "secretRef".`,
        };
      }
      return {
        ok: true,
        step: {
          ...base,
          kind: "fillSecretRef",
          ref: raw.ref,
          secretRef: raw.secretRef,
          ...(raw.submit !== undefined ? { submit: raw.submit } : {}),
        },
      };
  }
}

const sessionIdOf = (scope: McpInvocationContext.McpThreadInvocationScope): string =>
  `${scope.thread.providerSessionId}:${scope.thread.threadId}`;

const resolveCallerProjectId = Effect.fn("CuaHandlers.resolveCallerProjectId")(function* (
  scope: McpInvocationContext.McpThreadInvocationScope,
) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(scope.thread.threadId)
    .pipe(Effect.orElseSucceed(() => null));
  return shell?.projectId;
});

const handlers = {
  cua_status: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const cua = yield* CuaService.CuaService;
      return yield* cua.status({ includeFamilyMap: input.includeFamilyMap });
    }),
  ),

  cua_batch: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
        Effect.flatMap((current) => McpInvocationContext.requireThreadScope(current, "cua_batch")),
      );
      const cua = yield* CuaService.CuaService;
      const steps: CuaBatchStep[] = [];
      for (let i = 0; i < input.steps.length; i += 1) {
        const decoded = decodeBatchStep(input.steps[i]!, i);
        if (!decoded.ok) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: decoded.message,
          });
        }
        steps.push(decoded.step);
      }
      const projectId = yield* resolveCallerProjectId(scope);
      const finalObserve =
        input.finalObserve === false
          ? false
          : input.finalObserve === true || input.includeScreenshot === true
            ? {
                includeAccessibilityTree: true,
                ...(input.includeScreenshot !== undefined
                  ? { includeScreenshot: input.includeScreenshot }
                  : {}),
              }
            : undefined;
      const parsedTabId =
        input.tabId !== undefined && input.surface === "chrome" && /^\d+$/u.test(input.tabId)
          ? Number.parseInt(input.tabId, 10)
          : input.tabId;

      return yield* cua.runBatch({
        surface: input.surface,
        steps,
        sessionId: sessionIdOf(scope),
        observerId: scope.thread.threadId,
        scope,
        ...(projectId !== undefined ? { projectId } : {}),
        ...(input.targetId !== undefined ? { targetId: input.targetId } : {}),
        ...(input.hostId !== undefined ? { hostId: input.hostId } : {}),
        ...(input.pid !== undefined ? { pid: input.pid } : {}),
        ...(input.windowId !== undefined ? { windowId: input.windowId } : {}),
        ...(parsedTabId !== undefined ? { tabId: parsedTabId } : {}),
        ...(input.expectedControlGeneration !== undefined
          ? { expectedControlGeneration: input.expectedControlGeneration }
          : {}),
        ...(input.expectedObservationRevision !== undefined
          ? { expectedObservationRevision: input.expectedObservationRevision }
          : {}),
        ...(finalObserve !== undefined ? { finalObserve } : {}),
        ...(input.forceFullDiff !== undefined ? { forceFullDiff: input.forceFullDiff } : {}),
      });
    }),
  ),

  cua_desktop: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
        Effect.flatMap((current) =>
          McpInvocationContext.requireThreadScope(current, "cua_desktop"),
        ),
      );
      const cua = yield* CuaService.CuaService;
      const projectId = yield* resolveCallerProjectId(scope);

      return yield* cua.desktopAction({
        action: input.action,
        sessionId: sessionIdOf(scope),
        observerId: scope.thread.threadId,
        scope,
        ...(projectId !== undefined ? { projectId } : {}),
        ...(input.pid !== undefined ? { pid: input.pid } : {}),
        ...(input.windowId !== undefined ? { windowId: input.windowId } : {}),
        ...(input.targetId !== undefined ? { targetId: input.targetId } : {}),
        ...(input.ref !== undefined ? { ref: input.ref } : {}),
        ...(input.x !== undefined ? { x: input.x } : {}),
        ...(input.y !== undefined ? { y: input.y } : {}),
        ...(input.pointUnit !== undefined ? { pointUnit: input.pointUnit } : {}),
        ...(input.text !== undefined ? { text: input.text } : {}),
        ...(input.secretRef !== undefined ? { secretRef: input.secretRef } : {}),
        ...(input.key !== undefined ? { key: input.key } : {}),
        ...(input.modifiers !== undefined ? { modifiers: input.modifiers } : {}),
        ...(input.path !== undefined ? { path: input.path } : {}),
        ...(input.deltaX !== undefined ? { deltaX: input.deltaX } : {}),
        ...(input.deltaY !== undefined ? { deltaY: input.deltaY } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.bundleId !== undefined ? { bundleId: input.bundleId } : {}),
        ...(input.urls !== undefined ? { urls: input.urls } : {}),
        ...(input.args !== undefined ? { args: input.args } : {}),
        ...(input.newInstance !== undefined ? { newInstance: input.newInstance } : {}),
        ...(input.deliveryMode !== undefined ? { deliveryMode: input.deliveryMode } : {}),
        ...(input.includeScreenshot !== undefined
          ? { includeScreenshot: input.includeScreenshot }
          : {}),
        ...(input.forceFullDiff !== undefined ? { forceFullDiff: input.forceFullDiff } : {}),
        ...(input.expectedControlGeneration !== undefined
          ? { expectedControlGeneration: input.expectedControlGeneration }
          : {}),
        ...(input.expectedObservationRevision !== undefined
          ? { expectedObservationRevision: input.expectedObservationRevision }
          : {}),
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
        ...(input.sensitive !== undefined ? { sensitive: input.sensitive } : {}),
        ...(input.disposition !== undefined ? { disposition: input.disposition } : {}),
        ...(input.route !== undefined ? { route: input.route } : {}),
        ...(input.targetUrl !== undefined ? { targetUrl: input.targetUrl } : {}),
      });
    }),
  ),

  cua_chrome: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
        Effect.flatMap((current) => McpInvocationContext.requireThreadScope(current, "cua_chrome")),
      );
      const cua = yield* CuaService.CuaService;

      return yield* cua.chromeAction({
        action: input.action,
        sessionId: sessionIdOf(scope),
        observerId: scope.thread.threadId,
        scope,
        ...(input.sessionKey !== undefined ? { sessionKey: input.sessionKey } : {}),
        ...(input.clientName !== undefined ? { clientName: input.clientName } : {}),
        ...(input.sensitive !== undefined ? { sensitive: input.sensitive } : {}),
        ...(input.disposition !== undefined ? { disposition: input.disposition } : {}),
      });
    }),
  ),

  cua_docs: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const cua = yield* CuaService.CuaService;
      return yield* cua.getDocs(input.topic);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof CuaToolkit.tools>;

export const layer = McpToolAccess.toLayer(CuaToolkit, handlers);
