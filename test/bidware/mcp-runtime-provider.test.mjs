import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

// Run the Vercel entry in native Node ESM. Isolate authentication and the SDK
// transport so the handler can be exercised without a mailbox or HTTP server.
const boundaries = {
  "../src/mcp/auth.js": "export const configuracion = () => ({resource:'https://example.invalid/api/mcp'}); export const autenticar = async () => ({rol:'admin'});",
  "../src/mcp/servidor.js": "export const crearServidor = (_transport, _role, _now, options) => ({connect: () => globalThis.captureProvider(options.proveedorCorreo), close() {}});",
  "../src/mcp/transporte.js": "export function transporteApi() {} export function transporteEscritura() {}",
  "../src/mcp/confirmacion.js": "export function secretoConfirmacion() {}",
  "../src/mcp/contactos.js": "export function transporteContactos() {}",
  "../src/mcp/listas.js": "export function transporteListas() {}",
  "../src/mcp/escrituras.js": "export function aprobadoresDe() {}",
  "@modelcontextprotocol/node": "export class NodeStreamableHTTPServerTransport { handleRequest() {} }",
};
test("Node MCP handler passes the deployed email provider to write tools without Vite", async t => {
  const output = await build({ entryPoints: ["api/mcp.ts"], format: "esm", platform: "node", bundle: true, write: false,
    plugins: [{name:"isolated-handler", setup(builder) {
      builder.onResolve({filter: /.*/}, args => Object.hasOwn(boundaries, args.path) ? {path:args.path,namespace:"fixture"} : undefined);
      builder.onLoad({filter: /.*/,namespace:"fixture"}, args => ({contents:boundaries[args.path]}));
    }}] });
  const { default: handler } = await import("data:text/javascript;base64," + Buffer.from(output.outputFiles[0].text).toString("base64"));
  const old = process.env.VITE_FR8BID_OUTREACH_PROVIDER;
  t.after(() => {
    if (old === undefined) delete process.env.VITE_FR8BID_OUTREACH_PROVIDER;
    else process.env.VITE_FR8BID_OUTREACH_PROVIDER = old;
    delete globalThis.captureProvider;
  });
  const calls = [];
  globalThis.captureProvider = provider => calls.push(provider);
  for (const provider of [undefined, "resend", "gmail"]) {
    if (provider === undefined) delete process.env.VITE_FR8BID_OUTREACH_PROVIDER;
    else process.env.VITE_FR8BID_OUTREACH_PROVIDER = provider;
    await handler({method:"POST",headers:{}},{setHeader() {}});
  }
  assert.deepEqual(calls, ["gmail", "resend", "gmail"]);
});
