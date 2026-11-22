/** 认证/访问被拒是不可重试错误；schema 中的同名字段不算认证失败。 */
export function isAuthenticationError(error: unknown): boolean {
	if (error && typeof error === "object" && "status" in error && (error.status === 401 || error.status === 403)) return true;
	const text = error instanceof Error ? error.message : String(error);
	if (/^\s*(?:401|403)\b|\b(?:HTTP(?:\/[\d.]+)?(?:\s+status)?|status(?:\s+code)?|API error)\s*[:=(]?\s*(?:401|403)\b/i.test(text)) return true;
	if (/\b(?:invalid_json_schema|invalid_function_parameters|invalid_tool_schema)\b|\binvalid\s+(?:json\s+)?schema\b/i.test(text)) return false;
	return /\b(?:authentication_error|invalid_api_key|invalid_authentication|invalid_token|expired_token|token_expired|permission_denied|unauthori[sz]ed)\b|\b(?:authentication|authorization)\s+(?:failed|error)\b|\b(?:no|missing|invalid|incorrect|expired|revoked)\s+(?:api[ _-]?key|access[ _-]?token|credentials?)\b|\b(?:api[ _-]?key|access[ _-]?token|credentials?)\s+(?:is\s+|was\s+|has\s+been\s+)?(?:missing|invalid|incorrect|expired|revoked)\b/i.test(text);
}
