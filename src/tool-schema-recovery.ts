function toolName(value: unknown): string | undefined {
	if (!value || typeof value !== "object") return;
	const tool = value as { type?: unknown; name?: unknown; function?: { name?: unknown } };
	// namespace 包含多个工具，不能把它当作单个工具整体排除。
	if (tool.type === "namespace") return;
	const name = tool.function?.name ?? tool.name;
	return typeof name === "string" && name.length > 0 ? name : undefined;
}

/** 只从本次实际发送的声明定位工具，不猜测宿主工具注册顺序。 */
export function createToolSchemaRecovery(excluded: Set<string>) {
	let sentNames: (string | undefined)[] = [];
	return {
		reset() { sentNames = []; },
		filterPayload(payload: unknown): unknown {
			if (!payload || typeof payload !== "object") return payload;
			const request = payload as Record<string, unknown>;
			if (!Array.isArray(request.tools)) return payload;
			const tools = request.tools.filter((tool) => !excluded.has(toolName(tool) ?? ""));
			sentNames = tools.map(toolName);
			if (tools.length === request.tools.length) return payload;
			if (tools.length === 0) {
				const { tools: _tools, tool_choice: _choice, parallel_tool_calls: _parallel, ...rest } = request;
				return rest;
			}
			const choiceName = toolName(request.tool_choice);
			return { ...request, tools, ...(choiceName && excluded.has(choiceName) ? { tool_choice: "auto" } : {}) };
		},
		exclude(error: unknown): string | undefined {
			const text = error instanceof Error ? error.message : String(error);
			if (!/\b(?:invalid_json_schema|invalid_function_parameters|invalid_tool_schema)\b|\binvalid\s+(?:json\s+)?schema\b/i.test(text)) return;
			const indexes = [...new Set([...text.matchAll(/\btools(?:\[(\d+)\]|\.(\d+))\.(?:function\.)?(?:parameters|input_schema)\b/g)]
				.map((match) => Number(match[1] ?? match[2])))];
			if (indexes.length > 1) return;
			const named = /invalid\s+(?:json\s+)?schema\s+for\s+(?:function|tool)\s+['"]([^'"]+)['"]/i.exec(text)?.[1];
			const name = indexes.length === 1 ? sentNames[indexes[0]] : named;
			if (!name || (named && named !== name) || sentNames.filter((sent) => sent === name).length !== 1 || excluded.has(name)) return;
			excluded.add(name);
			return name;
		},
	};
}
