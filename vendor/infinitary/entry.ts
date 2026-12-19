// The one door into the pinned Infinitary copy: scripts/build-core.ts bundles this against the
// copy's sources (the @core and @shared aliases name them), and src/cli/core-host.ts loads the
// result. Nothing else in austere-axi imports from the pinned copy.
export { registerBunOAuthFlows as registerSignIns } from "@earendil-works/pi-ai/bun-oauth";
export { startCore } from "@core/index";
export { forkChildProcess } from "@core/sql/forkChildProcess";
export { absentKeychain } from "@core/host";
export { captureLoginPath } from "@core/hostEnv";
export { configureWindowsGit, findWindowsGit } from "@core/windowsGit";
export { PROTOCOL_VERSION, VIEW_INVOKE_CHANNELS } from "@shared/ipc";
export { nativeSecrets } from "../../main/host/nativeSecrets";
export { createProcessKeychain, createProcessKeychainFile } from "../../main/host/keychainProcess";
export { buildFrameDocument } from "@shared/plugins/frameDocument";
export { frameCsp } from "@shared/plugins/containment";
export { cardBodyMarkup } from "@shared/cardBodyMarkup";
export { frameStylesheet } from "../../renderer/src/plugins/frames/frameStylesheet";
export { memoryPressureStandIn, readResourceMemory } from "../../main/host/resourceMemory";
export { threadDiscovery } from "@core/placed/diskVolumes";
