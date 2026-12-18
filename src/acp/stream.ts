import { Readable, Writable } from "node:stream";
import { ndJsonStream, type Stream } from "@agentclientprotocol/sdk";

/**
 * Converts Node.js Readable/Writable streams (such as process.stdin/stdout
 * or a child process's stdio pipes) into an ACP NDJSON Stream.
 */
export function nodeToAcpStream(
  output: NodeJS.WritableStream,
  input: NodeJS.ReadableStream,
): Stream {
  const webWritable = Writable.toWeb(output as Writable) as WritableStream<Uint8Array>;
  const webReadable = Readable.toWeb(input as Readable) as ReadableStream<Uint8Array>;
  return ndJsonStream(webWritable, webReadable);
}
