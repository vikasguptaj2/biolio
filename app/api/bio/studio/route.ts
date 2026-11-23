import { NextRequest } from "next/server";
import { getBioStudio, saveBioStudio } from "@/lib/server/bio/studio";

export async function GET() {
  return getBioStudio();
}

export async function POST(request: NextRequest) {
  return saveBioStudio(request);
}
