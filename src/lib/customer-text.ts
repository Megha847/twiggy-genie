export function customerText(text: string) {
  if (/\b(MCP|JSON|SQL|stack trace|ECONN|API server|tool call)\b/i.test(text)) {
    return "Something went wrong. Please try again.";
  }
  return text
    .replace(/\b[A-Z][A-Z_]{3,}:\s*/g, "")
    .replace(/\bETA\b/g, "delivery time")
    .replace(/\bpreview\b/gi, "order summary");
}
