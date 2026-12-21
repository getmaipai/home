export function pushDeviceLabel(userAgent: string): string {
  const browser = userAgent.includes("Firefox")
    ? "Firefox"
    : userAgent.includes("Chrome")
      ? "Chrome"
      : userAgent.includes("Safari")
        ? "Safari"
        : undefined;

  const place = userAgent.includes("iPhone")
    ? "iPhone"
    : userAgent.includes("iPad")
      ? "iPad"
      : userAgent.includes("Android")
        ? "Android"
        : userAgent.includes("Macintosh")
          ? "Mac"
          : userAgent.includes("Windows")
            ? "Windows"
            : undefined;

  if (!browser || !place) return "A browser";
  return `${browser} on ${place}`;
}