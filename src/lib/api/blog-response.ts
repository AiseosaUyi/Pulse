/**
 * POST /api/v1/blog-posts response: the create result, plus `id` and
 * `data.id` (both the new post's id) so callers that read the usual
 * `{ data: { id } }` shape find it (Sippy Admin's marketing approvals read
 * `data.id`, then `id`, and got null). The original top-level fields stay
 * for existing callers.
 */
export function blogCreateResponse<T extends { postId: string }>(result: T) {
  return { ...result, id: result.postId, data: { ...result, id: result.postId } };
}
