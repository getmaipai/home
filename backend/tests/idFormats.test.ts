import { describe, expect, test } from "bun:test";
import * as ids from "@/lib/id";

const TABLE: ReadonlyArray<readonly [string, string, number]> = [
  ["newPersonId", "person-", 10],
  ["newBiometricPrintId", "print-", 10],
  ["newJobId", "job-", 10],
  ["newConversationTurnId", "turn-", 10],
  ["newReplyFeedbackId", "rf-", 10],
  ["newConversationId", "conv-", 10],
  ["newChatFolderId", "folder-", 10],
  ["newClonedVoiceId", "voice-", 16],
  ["newGitConnectionId", "gitc-", 10],
  ["newCodingSessionId", "csess-", 10],
  ["newCodingEventId", "cevt-", 10],
  ["newCodingPlanItemId", "cplan-", 10],
  ["newCodingMessageId", "cmsg-", 10],
  ["newCodingRequestId", "creq-", 10],
  ["newCodingProjectId", "proj-", 10],
  ["newCodingPullRequestId", "cpr-", 10],
  ["newCodingWorktreeId", "wtree-", 10],
  ["newCodingCheckpointId", "cp-", 10],
  ["newCodingHelperId", "chelp-", 10],
  ["newTrackerTickId", "tick-", 10],
  ["newCommandId", "cmd-", 10],
  ["newNotificationId", "notif-", 10],
  ["newIssueId", "issue-", 10],
  ["newEndpointId", "endpoint-", 10],
  ["newDeviceId", "device-", 10],
  ["newDeviceTokenId", "devtok-", 10],
  ["newEntityId", "ent-", 10],
  ["newPlaceViewId", "pview-", 10],
  ["newPlaceLandmarkId", "plm-", 10],
  ["newRelationshipId", "rel-", 10],
  ["newOpenQuestionId", "oq-", 10],
  ["newGrantId", "grant-", 10],
  ["newErrandGrantId", "egrant-", 10],
  ["newGoalId", "goal-", 10],
  ["newGoalReviewId", "greview-", 10],
  ["newTaskGrantId", "tgrant-", 10],
  ["newTaskGrantUseId", "tguse-", 10],
  ["newTrackerId", "tracker-", 10],
  ["newTrackerRowId", "trow-", 10],
  ["newTrackerColumnId", "col-", 6],
  ["newApprovalId", "approval-", 10],
  ["newPictureJobId", "pic-", 10],
  ["newPodcastShowRateId", "psr-", 10],
  ["newReceivedBackupId", "recvbak-", 10],
  ["newListId", "list-", 10],
  ["newListItemId", "item-", 10],
  ["newToolUndoId", "blk-", 10],
  ["newNasMountId", "nasmount-", 10],
  ["newEpisodeId", "ep-", 10],
  ["newFileId", "file-", 10],
  ["newVideoJobId", "vid-", 10],
  ["newVideoFavoriteId", "vfav-", 10],
  ["newAdultMarkLogId", "amark-", 10],
  ["newShareId", "share-", 10],
  ["newArtifactId", "art-", 10],
  ["newArtifactKey", "artk-", 10],
  ["newProjectId", "project-", 10],
  ["newProjectArtifactId", "projart-", 10],
  ["newFeedId", "feed-", 10],
  ["newNewsItemId", "news-", 10],
  ["newNewsInterestId", "interest-", 10],
  ["newNewsSaveId", "save-", 10],
  ["newReferenceSaveId", "refsave-", 10],
  ["newNewsReadId", "read-", 10],
  ["newNewsSearchRecentId", "recent-", 10],
  ["newFileReferenceId", "fref-", 10],
  ["newMediaItemId", "media-", 10],
  ["newMediaSourceId", "msrc-", 10],
  ["newMediaProgressId", "mprg-", 10],
  ["newMadeArtistId", "mband-", 10],
  ["newSongStyleId", "sstyle-", 10],
  ["newMediaCollectionId", "mcol-", 10],
  ["newMusicJobId", "mus-", 10],
  ["newMadeAlbumId", "malbum-", 10],
  ["newMadeRevisionId", "mrev-", 10],
  ["newApiKeyId", "key_", 24],
  ["newLoraId", "lora-", 10],
  ["newCreationId", "crt-", 10],
  ["newTranscriptId", "transcript-", 10],
  ["newTranscriptRevisionId", "trev-", 10],
  ["newCaptionTrackId", "caption-", 10],
  ["newCareCardId", "card-", 10],
  ["newIntegrationId", "integ-", 10],
  ["newScheduledTaskId", "sched-", 10],
  ["newErrandId", "errand-", 10],
  ["newPriceWatchId", "pwatch-", 10],
  ["newJournalId", "jrn-", 10],
  ["newLinkedAccountId", "acct-", 10],
];

describe("id generators", () => {
  test("the table covers every newXxxId export", () => {
    const exported = Object.keys(ids).filter((name) => /^new[A-Z]/.test(name)).sort();
    expect(TABLE.map(([name]) => name).sort()).toEqual(exported);
  });
  for (const [name, prefix, length] of TABLE) {
    test(`${name} returns ${prefix} plus ${length} lowercase letters and digits`, () => {
      const make = (ids as unknown as Record<string, () => string>)[name]!;
      const value = make();
      expect(value.startsWith(prefix)).toBe(true);
      expect(value.slice(prefix.length)).toMatch(new RegExp(`^[a-z0-9]{${length}}$`));
    });
  }
  test("two ids from the same generator differ", () => {
    expect(ids.newPersonId()).not.toBe(ids.newPersonId());
  });
  test("randomSuffix returns the requested number of characters", () => {
    expect(ids.randomSuffix(6)).toMatch(/^[a-z0-9]{6}$/);
  });
});
