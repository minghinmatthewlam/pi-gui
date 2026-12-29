export function shortErrorText(message: string): string {
  const firstLine = message.split(/\r?\n/).find((line) => line.trim()) ?? message;
  return firstLine.length > 140 ? `${firstLine.slice(0, 140)}…` : firstLine;
}

/** Known send failures map to "what happened → what to do" (design.md #5). */
export function describeComposerError(lastError: string): { title: string; advice: string } | null {
  if (/not loaded|load.*model|model.*not.*available/i.test(lastError))
    return {
      title: "The selected model is not loaded.",
      advice: "Load the model on your local server, then send again.",
    };
  if (
    /model.?not.?found|unknown model|no such model|model .* (?:not found|does not exist)/i.test(
      lastError,
    )
  )
    return {
      title: "The selected model is unavailable.",
      advice: "Pick another model or configure this model with the provider, then try again.",
    };
  if (
    /maximum context length|context (?:length|window|limit).*(?:exceed|limit|overflow)|context_length_exceeded|too many tokens|prompt is too long/i.test(
      lastError,
    )
  )
    return {
      title: "The conversation exceeds the model's context limit.",
      advice: "Compact the conversation or start a new thread with less history.",
    };
  if (
    /invalid api key|unauthorized|authentication|credentials|not authorized|\b(?:401|403)\b|sign in|login/i.test(
      lastError,
    )
  )
    return {
      title: "The provider rejected the credentials.",
      advice: "Sign in again or update the API key in Settings → Providers.",
    };
  if (
    /insufficient_quota|quota exceeded|out of budget|billing|usage limit|available balance|payment|credit/i.test(
      lastError,
    )
  )
    return {
      title: "The provider account has reached its limit.",
      advice: "Check billing or usage limits, or switch to another model or provider.",
    };
  if (
    /overloaded|server[\s_-]?busy|at capacity|high demand|currently experiencing/i.test(lastError)
  )
    return {
      title: "The provider is overloaded.",
      advice: "Wait a moment, then try again, or switch model or provider.",
    };
  if (/rate[\s_-]?limit|\b429\b|too many requests/i.test(lastError))
    return {
      title: "The provider is rate-limiting requests.",
      advice: "Wait a moment, then try again, or switch model or provider.",
    };
  if (/timed? out|timeout|etimedout|deadline exceeded/i.test(lastError))
    return {
      title: "The provider didn't respond in time.",
      advice: "Check the connection and try again in a moment.",
    };
  if (
    /\b(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|EPIPE|EAI_AGAIN)\b|fetch failed|network (?:error|request failed|is unreachable)|socket (?:error|hang up|closed)|connection (?:reset|refused|closed|lost)|net::ERR_|getaddrinfo|premature close|unexpected eof|broken pipe|stream (?:ended|disconnected)|(?:^|\bHTTP\s+|\bstatus(?: code)?\s*[:=]?\s*)409\b|\bservice unavailable\b/i.test(
      lastError,
    )
  )
    return {
      title: "The provider server is unreachable.",
      advice: "Check the provider connection and configured address, then try again.",
    };
  if (
    /\b5\d\d\b|internal server error|bad gateway|gateway time-?out|upstream.*error|provider returned.*error|server error/i.test(
      lastError,
    )
  )
    return {
      title: "The provider returned a server error.",
      advice: "Try again in a moment; if it persists, switch model or provider.",
    };
  if (/declined|approval/i.test(lastError))
    return {
      title: "The action was declined.",
      advice: "Approve the action or rephrase the task so it does not need it.",
    };
  if (/sandbox/i.test(lastError))
    return {
      title: "The sandbox refused the operation.",
      advice: "Retry with host_access:true or approve running outside the sandbox.",
    };
  // Unknown errors keep their verbatim text without an invented title.
  return null;
}
