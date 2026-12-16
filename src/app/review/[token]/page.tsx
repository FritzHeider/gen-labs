import { cookies } from "next/headers";
import ClientReviewWorkspace, {
  ClientReviewInitialState,
} from "@/components/review/ClientReviewWorkspace";
import { getShareLinkByToken } from "@/lib/db/repositories/project-repository";
import { GridRequestError } from "@/lib/grids/presets";
import {
  resolveShareLinkForReview,
  ReviewAuthRequiredError,
  reviewCookieName,
} from "@/lib/review";

export const dynamic = "force-dynamic";

export default async function ClientReviewPage(props: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await props.params;
  let initialState: ClientReviewInitialState;

  try {
    const cookieStore = await cookies();
    const linkRecord = await getShareLinkByToken(token);
    const cookieToken = linkRecord ? cookieStore.get(reviewCookieName(linkRecord.id))?.value : undefined;
    const payload = await resolveShareLinkForReview(token, cookieToken);
    initialState = { status: "ready", initialPayload: payload };
  } catch (error: unknown) {
    if (error instanceof ReviewAuthRequiredError) {
      initialState = {
        status: "password_required",
        token,
        meta: error.meta,
      };
    } else if (error instanceof GridRequestError && error.status === 410) {
      initialState = { status: "expired", token };
    } else {
      initialState = { status: "not_found", token };
    }
  }

  return <ClientReviewWorkspace initialState={initialState} />;
}
