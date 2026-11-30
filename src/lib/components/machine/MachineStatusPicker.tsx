import {
  DowntimeReason,
  REASON_LABEL,
  REASON_COLOR,
  STATUS_OPTIONS,
  COMMENT_MAX_LENGTH,
  StatusDraft,
} from "@/lib/api/downtimeRecordsApi";

/**
 * Default machine statuses for the operator, plus "Other" with a free-text comment
 * for anything not on the list. The comment is optional for the default statuses.
 */
export default function MachineStatusPicker({
  value,
  onChange,
  compact = false,
}: {
  value: StatusDraft;
  onChange: (next: StatusDraft) => void;
  compact?: boolean;
}) {
  const options: DowntimeReason[] = [...STATUS_OPTIONS, "other"];
  const custom = value.reason === "other";

  const chip = compact
    ? "text-[10px] px-2 py-0.5 rounded-full"
    : "text-xs px-3 py-1.5 rounded-lg";
  const input = compact
    ? "text-[11px] rounded-md px-2 py-1"
    : "text-sm rounded-lg px-3 py-2";

  return (
    <div className={`flex flex-col ${compact ? "gap-1.5" : "gap-2"}`}>
      <div className={`flex flex-wrap ${compact ? "gap-1" : "gap-2"}`}>
        {options.map((r) => {
          const active = value.reason === r;
          return (
            <button
              key={r}
              type="button"
              onClick={() => onChange({ ...value, reason: r })}
              className={`${chip} border transition-colors ${
                active ? "font-semibold" : "border-gray-200 dark:border-zinc-700 text-gray-600 dark:text-zinc-300 hover:border-blue-400"
              }`}
              style={active ? { backgroundColor: `${REASON_COLOR[r]}20`, borderColor: REASON_COLOR[r], color: REASON_COLOR[r] } : undefined}
            >
              {r === "other" ? "Other…" : REASON_LABEL[r]}
            </button>
          );
        })}
      </div>

      <input
        type="text"
        value={value.comment}
        maxLength={COMMENT_MAX_LENGTH}
        // typing a comment with no status picked means a custom status
        onChange={(e) => onChange({ reason: value.reason || "other", comment: e.target.value })}
        placeholder={custom ? "Describe the machine status (required)" : "Comment (optional) — or describe your own status"}
        className={`${input} border bg-gray-50 dark:bg-zinc-800 text-gray-800 dark:text-zinc-200 placeholder:text-gray-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500 ${
          custom && !value.comment.trim() ? "border-amber-300 dark:border-amber-700" : "border-gray-200 dark:border-zinc-700"
        }`}
      />
    </div>
  );
}
