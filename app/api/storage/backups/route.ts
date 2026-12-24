import { profileBackupsGetResponse, profileBackupsPostResponse } from "@/src/server";

export async function GET() {
	return profileBackupsGetResponse();
}

export async function POST() {
	return profileBackupsPostResponse();
}
