-- Additive, non-destructive indexes for common access paths.
-- No columns are dropped, no data is rewritten.
CREATE INDEX IF NOT EXISTS "Profile_visibility_idx" ON "Profile"("visibility");
CREATE INDEX IF NOT EXISTS "Profile_universityId_idx" ON "Profile"("universityId");
CREATE INDEX IF NOT EXISTS "ConversationParticipant_userId_idx" ON "ConversationParticipant"("userId");
CREATE INDEX IF NOT EXISTS "PostLike_userId_idx" ON "PostLike"("userId");
CREATE INDEX IF NOT EXISTS "PostSave_userId_idx" ON "PostSave"("userId");
CREATE INDEX IF NOT EXISTS "Session_expiresAt_idx" ON "Session"("expiresAt");
CREATE INDEX IF NOT EXISTS "CourseResource_ownerId_idx" ON "CourseResource"("ownerId");
CREATE INDEX IF NOT EXISTS "Conversation_updatedAt_idx" ON "Conversation"("updatedAt");
CREATE INDEX IF NOT EXISTS "Opportunity_type_idx" ON "Opportunity"("type");
