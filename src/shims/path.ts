// Browser stand-in for Node's "path", which kuromoji's dictionary loader uses only to build URLs
// (path.join(dictPath, file)). Nothing else in the browser bundle imports "path".
export function join(...parts: string[]): string {
  return parts.filter(Boolean).join('/').replace(/\/{2,}/g, '/')
}
export default { join }
