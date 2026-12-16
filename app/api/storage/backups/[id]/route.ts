import { profileBackupDeleteResponse } from "@/src/server";

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	return profileBackupDeleteResponse(id);
}
