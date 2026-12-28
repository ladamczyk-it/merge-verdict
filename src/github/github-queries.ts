import { pageFields } from './pull-request-comments.js';

const authoredBodyFields = `${pageFields}
  nodes { fullDatabaseId body viewerDidAuthor }`;

export const threadsQuery = `query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) {
        ${pageFields}
        nodes { id comments(first: 100) { ${authoredBodyFields} } }
      }
    }
  }
}`;

export const commentsQuery = `query ($threadId: ID!, $cursor: String) {
  node(id: $threadId) {
    ... on PullRequestReviewThread { comments(first: 100, after: $cursor) { ${authoredBodyFields} } }
  }
}`;

export const reviewsQuery = `query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      viewerDidAuthor
      reviews(first: 100, after: $cursor) { ${authoredBodyFields} }
    }
  }
}`;

export const dismissableReviewsQuery = `query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviews(first: 100, after: $cursor) { ${pageFields} nodes { id viewerDidAuthor state } }
    }
  }
}`;

export const pullRequestStateQuery = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { isDraft headRefOid updatedAt }
  }
}`;

export const dismissMutation = `mutation ($reviewId: ID!, $message: String!) {
  dismissPullRequestReview(input: { pullRequestReviewId: $reviewId, message: $message }) {
    pullRequestReview { id }
  }
}`;
