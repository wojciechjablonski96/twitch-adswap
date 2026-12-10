// Entry point of the code injected into Twitch's player worker.
// The page puts the configuration in a global before this code runs.

import type { Config } from '../config.ts';
import { CONFIG_GLOBAL } from '../messages.ts';
import { installWorkerHook, type WorkerScope } from './hook.ts';

const scope = globalThis as unknown as WorkerScope & Record<typeof CONFIG_GLOBAL, Config | undefined>;
const config = scope[CONFIG_GLOBAL];
if (config) installWorkerHook(scope, config);
