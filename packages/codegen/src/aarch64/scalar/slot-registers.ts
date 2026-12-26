import type { FunctionIR } from "@tint/ir/scalar";
import {
  planSlotHomes,
  type ReferenceHomes,
  type SlotHomes,
} from "../../scalar/slot-registers.ts";
import { canInlineCellAccess } from "./leaf-registers.ts";

export type { ReferenceHomes, SlotHomes };

/** Assigns AArch64 callee-saved registers (`d8..d15` and `words`) to slot
 * groups via the shared interference-coloring planner. */
export function slotHomes(
  fn: FunctionIR,
  integerSlots: Uint8Array,
  groups: Uint32Array | undefined,
  words: readonly number[],
  references: ReferenceHomes | undefined,
  maxWork: number = 2000000,
  /** Dense live-in table limit in words (tests force the list form). */
  denseRowWords?: number,
  inlineCall?: (target: number) => boolean,
): SlotHomes | undefined {
  return planSlotHomes(
    fn,
    integerSlots,
    groups,
    words,
    references,
    maxWork,
    denseRowWords,
    inlineCall,
    {
      canInlineCell: canInlineCellAccess,
      allowRecordTerminator: true,
      floatRegisters: 8,
      floatBase: 8,
      allowSafepointReferences: true,
      generalPairs: true,
    },
  );
}
