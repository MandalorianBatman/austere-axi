// Does nothing. Until 0.46.0 this was the Copilot CLI extension that woke an idle session; a link to it in
// ~/.copilot/extensions/ must still load, and Copilot expects an extension to join its session.
import { joinSession } from "@github/copilot-sdk/extension";

await joinSession();
