// What typing into an editor field feels like, shared by number, color and
// alpha fields, close to Figma's: focusing selects the whole value so typing
// replaces it, Enter applies and keeps the field focused with the new value
// selected, Tab or leaving the field applies, Escape throws the draft away
// and leaves the field, and the arrow keys step the value at once. Text
// that can't be read puts the old value back instead of saving anything.

import {
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export interface StepKeys {
  /** 1 for ArrowUp, -1 for ArrowDown. */
  direction: 1 | -1;
  /** Shift was held: a big step. */
  big: boolean;
  /** Alt was held: a fine step. */
  fine: boolean;
}

export interface FieldDraftOptions {
  /** What the field shows when nobody is typing. */
  display: string;
  /** Applies typed text. The draft is dropped whatever it returns. */
  commit: (text: string) => void;
  /** Steps the value from the arrow keys; leave out to let them move the caret. */
  step?: (keys: StepKeys, draft: string | null) => void;
}

export function useFieldDraft({ display, commit, step }: FieldDraftOptions) {
  const [draft, setDraftState] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const skipBlur = useRef(false);
  const justFocused = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [selectTick, setSelectTick] = useState(0);

  const setDraft = (next: string | null) => {
    draftRef.current = next;
    setDraftState(next);
  };

  /** Selects the whole value once the field shows its new text. */
  const selectSoon = () => setSelectTick((tick) => tick + 1);

  useLayoutEffect(() => {
    if (selectTick === 0) return;
    const input = inputRef.current;
    if (input !== null && input.ownerDocument.activeElement === input) {
      input.select();
    }
  }, [selectTick]);

  const apply = () => {
    const text = draftRef.current;
    setDraft(null);
    if (text !== null) commit(text);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Keys that confirm or move through an input method's candidates belong
    // to the input method, not the field.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      apply();
      selectSoon();
    } else if (event.key === "Escape") {
      event.preventDefault();
      // The field keeps Escape, so the editor doesn't also clear the selection.
      event.stopPropagation();
      setDraft(null);
      skipBlur.current = true;
      event.currentTarget.blur();
    } else if (
      step !== undefined &&
      (event.key === "ArrowUp" || event.key === "ArrowDown")
    ) {
      event.preventDefault();
      const current = draftRef.current;
      setDraft(null);
      step(
        {
          direction: event.key === "ArrowUp" ? 1 : -1,
          big: event.shiftKey,
          fine: event.altKey,
        },
        current,
      );
      selectSoon();
    }
  };

  const onBlur = () => {
    justFocused.current = false;
    if (skipBlur.current) {
      skipBlur.current = false;
      return;
    }
    apply();
  };

  const onFocus = (event: FocusEvent<HTMLInputElement>) => {
    justFocused.current = true;
    event.currentTarget.select();
  };

  // A click that focuses the field would put the caret where the pointer
  // is and lose the select-all; keep it unless the person drag-selected.
  const onMouseUp = (event: MouseEvent<HTMLInputElement>) => {
    if (!justFocused.current) return;
    justFocused.current = false;
    const input = event.currentTarget;
    if (input.selectionStart === input.selectionEnd) {
      event.preventDefault();
      input.select();
    }
  };

  return {
    draft,
    shown: draft ?? display,
    setDraft,
    inputRef,
    selectSoon,
    inputProps: {
      ref: inputRef,
      value: draft ?? display,
      onChange: (event: { target: { value: string } }) =>
        setDraft(event.target.value),
      onKeyDown,
      onBlur,
      onFocus,
      onMouseUp,
    },
  };
}
