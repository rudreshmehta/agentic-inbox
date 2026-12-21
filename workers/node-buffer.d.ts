// Minimal typing for the one node:buffer API we use (runtime: nodejs_compat).
// The project has no @types/node for the Worker build.
declare module "node:buffer" {
	export const Buffer: { from(data: string, encoding: "base64"): Uint8Array };
}
