export function requestLogFields(request: { id: string; method: string; url: string; hostname?: string; ip: string }): Record<string, string | undefined> {
  return { id: request.id, method: request.method, url: request.url.split("?")[0], hostname: request.hostname, remoteAddress: request.ip };
}
