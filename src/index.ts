import { VERSION, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerContinueInput } from "./continue.ts";
import { registerNewContinue } from "./new-continue.ts";
import { registerRetryControl } from "./retry-control.ts";
import { registerUsabilityTest } from "./usability-test.ts";

export default function interruptControl(pi: ExtensionAPI) {
	const version = /^([1-9]\d*)\.(0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(VERSION);
	if (!version || version[0] !== VERSION || (version[1] === "1" && Number(version[2]) < 8)) {
		throw new Error("pi-interrupt-control requires Pi >=1.8.0 (stable)");
	}

	registerContinueInput(pi);
	registerRetryControl(pi);
	registerNewContinue(pi);
	registerUsabilityTest(pi);
}
