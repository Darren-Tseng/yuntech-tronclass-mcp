export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

export function ok(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

export function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

/** 把作业/教材等巢状物件压成可读的单行摘要，方便模型快速判读。 */
export function brief(item: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const key of ["id", "title", "name", "name_zh", "due_time", "end_time", "deadline", "status", "completed", "submitted"]) {
    const value = item[key];
    if (value !== undefined && value !== null && value !== "") parts.push(`${key}=${String(value)}`);
  }
  return parts.join(" | ") || JSON.stringify(item);
}
