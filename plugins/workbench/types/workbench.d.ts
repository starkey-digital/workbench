// The Workbench plugin's contract: the session state it keeps (`$.state`).

/** One worker tool, as the Workbench server lists it (`POST /mod/tools`). */
export type WorkbenchWorkerTool = {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
};

/** The worker tools this session claimed and the key every call carries. */
export type WorkbenchWorkerTools = { key: string; tools: WorkbenchWorkerTool[] };

declare module 'claude-code' {
	interface PluginState {
		workbench: { workerTools: WorkbenchWorkerTools };
	}
}
