import { useEffect, useRef, useState } from "react";

const MAX_LENGTH = 500; // same limit as the backend

/** Asks the operator what the "Other" status is before it is logged */
export default function OtherStatusModal({
  saving,
  onSubmit,
  onClose,
}: {
  saving: boolean;
  onSubmit: (description: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const canSubmit = text.trim().length > 0 && !saving;

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = () => {
    if (canSubmit) onSubmit(text.trim());
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="other-status-title"
        className="w-full max-w-md rounded-2xl bg-white dark:bg-zinc-900 border border-gray-200 dark:border-zinc-700 shadow-xl p-5"
      >
        <h2 id="other-status-title" className="text-base font-bold text-gray-900 dark:text-zinc-50">
          Log other status
        </h2>
        <p className="mt-1 text-sm text-gray-500 dark:text-zinc-400">What is the machine doing? This is shown in the status log.</p>
        <textarea
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value.slice(0, MAX_LENGTH))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          rows={3}
          placeholder="e.g. Changing the saw blade"
          className="mt-4 w-full resize-none rounded-xl border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2.5 text-[15px] text-gray-900 dark:text-zinc-100 placeholder:text-gray-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <p className="mt-1 text-right text-xs text-gray-400 dark:text-zinc-500 tabular-nums">
          {text.length}/{MAX_LENGTH}
        </p>
        <div className="mt-3 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-11 px-4 rounded-xl border border-gray-200 dark:border-zinc-700 text-sm font-medium text-gray-700 dark:text-zinc-200 hover:bg-gray-50 dark:hover:bg-zinc-800"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!canSubmit}
            className="h-11 px-5 rounded-xl bg-gray-900 dark:bg-zinc-100 text-sm font-semibold text-white dark:text-zinc-900 hover:bg-gray-800 dark:hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {saving ? "Logging…" : "Log status"}
          </button>
        </div>
      </div>
    </div>
  );
}
