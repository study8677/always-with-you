export function isLocal(url: string | URL) {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)
}
