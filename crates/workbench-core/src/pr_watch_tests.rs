use super::*;
use serde_json::json;

const AFTER: &str = "2026-12-20T10:00:00Z";

fn now() -> DateTime<Utc> {
    "2026-12-20T12:00:00Z".parse().unwrap()
}

fn watch() -> PrWatch {
    PrWatch {
        id: "w".into(),
        feedback_after: AFTER.into(),
        ..PrWatch::default()
    }
}

fn rounds(watch: &PrWatch) -> u32 {
    watch.told["7"].rounds
}

fn check(name: &str, bucket: &str, ended: &str) -> GitHubCheckDetail {
    GitHubCheckDetail {
        name: name.into(),
        bucket: bucket.into(),
        workflow: "CI".into(),
        link: format!("https://ci/{name}"),
        started_at: None,
        completed_at: Some(ended.into()),
        description: String::new(),
    }
}

fn open_pr() -> PrState {
    PrState {
        number: 7,
        url: "https://github.com/o/r/pull/7".into(),
        state: "OPEN".into(),
        head: "abcdef0123".into(),
        base: "main".into(),
        conflicts: false,
        checks: vec![check("lint", "pass", "2026-12-20T11:00:00Z")],
        feedback: vec![],
    }
}

fn told(watch: &PrWatch, pr: &PrState) -> (PrWatch, String) {
    let step = step(watch, pr, now());
    (
        step.watch.expect("still watching"),
        step.prompt.expect("news"),
    )
}

fn quiet(watch: &PrWatch, pr: &PrState) -> PrWatch {
    let step = step(watch, pr, now());
    assert_eq!(step.prompt, None);
    step.watch.expect("still watching")
}

#[test]
fn a_healthy_pr_is_followed_quietly() {
    let next = quiet(&watch(), &open_pr());
    assert_eq!((next.pr, rounds(&next)), (Some(7), 0));
}

#[test]
fn a_failure_is_told_once_until_it_fails_again() {
    let mut pr = open_pr();
    pr.checks
        .push(check("rust", "fail", "2026-12-20T11:00:00Z"));
    let (next, prompt) = told(&watch(), &pr);
    assert!(
        prompt.contains("Checks failed on abcdef0: rust (https://ci/rust)."),
        "{prompt}"
    );
    quiet(&next, &pr);
    pr.checks[1].completed_at = Some("2026-12-20T11:30:00Z".into());
    let (next, _) = told(&next, &pr);
    assert_eq!(rounds(&next), 2);
}

#[test]
fn a_rerun_that_passes_doesnt_tell_the_other_failure_again() {
    let mut pr = open_pr();
    pr.checks = vec![
        check("lint", "fail", "2026-12-20T11:00:00Z"),
        check("rust", "fail", "2026-12-20T11:01:00Z"),
    ];
    let (next, _) = told(&watch(), &pr);
    pr.checks[0].bucket = "pending".into();
    let next = quiet(&next, &pr);
    pr.checks[0].bucket = "pass".into();
    let next = quiet(&next, &pr);
    pr.checks[0] = check("lint", "fail", "2026-12-20T11:40:00Z");
    let (_, prompt) = told(&next, &pr);
    assert!(
        prompt.contains("lint") && !prompt.contains("rust"),
        "{prompt}"
    );
}

#[test]
fn a_failure_waits_for_the_other_checks_but_not_forever() {
    let mut pr = open_pr();
    pr.checks = vec![
        check("rust", "fail", "2026-12-20T11:55:00Z"),
        check("e2e", "pending", "0001-01-01T00:00:00Z"),
    ];
    let next = quiet(&watch(), &pr);
    pr.checks[0].completed_at = Some("2026-12-20T11:49:00Z".into());
    told(&next, &pr);
}

#[test]
fn a_cancelled_check_is_no_failure() {
    let mut pr = open_pr();
    pr.checks = vec![check("rust", "cancel", "2026-12-20T11:00:00Z")];
    quiet(&watch(), &pr);
}

#[test]
fn a_conflict_is_told_once_per_head() {
    let mut pr = open_pr();
    pr.conflicts = true;
    let (next, prompt) = told(&watch(), &pr);
    assert!(prompt.contains("conflicts with its base branch, main"));
    let next = quiet(&next, &pr);
    pr.head = "fedcba".into();
    told(&next, &pr);
}

#[test]
fn only_feedback_since_the_watch_began_is_news() {
    let feedback = |author: &str, at: &str, changes_requested| Feedback {
        author: author.into(),
        at: at.into(),
        changes_requested,
    };
    let mut pr = open_pr();
    pr.feedback = vec![feedback("ann", "2026-12-20T09:00:00Z", true)];
    let next = quiet(&watch(), &pr);
    pr.feedback
        .push(feedback("bob", "2026-12-20T11:00:00Z", false));
    pr.feedback
        .push(feedback("bob", "2026-12-20T11:05:00Z", true));
    pr.feedback
        .push(feedback("cy", "2026-12-20T11:06:00Z", false));
    let (next, prompt) = told(&next, &pr);
    assert!(
        prompt.contains("New review feedback from bob (changes requested), cy."),
        "{prompt}"
    );
    quiet(&next, &pr);
}

#[test]
fn a_merge_is_told_and_the_next_pr_starts_afresh() {
    let mut pr = open_pr();
    let following = quiet(&watch(), &pr);
    pr.state = "MERGED".into();
    let (next, prompt) = told(&following, &pr);
    assert!(prompt.contains("was merged"));
    assert_eq!(next, watch());

    pr.state = "CLOSED".into();
    assert_eq!(quiet(&following, &pr).pr, None);
}

#[test]
fn a_reopened_pr_keeps_what_was_told() {
    let mut pr = open_pr();
    pr.checks = vec![check("rust", "fail", "2026-12-20T11:00:00Z")];
    let (next, _) = told(&watch(), &pr);
    pr.state = "CLOSED".into();
    let next = quiet(&next, &pr);
    pr.state = "OPEN".into();
    assert_eq!(rounds(&quiet(&next, &pr)), 1);
}

#[test]
fn the_last_round_ends_the_watch() {
    let mut pr = open_pr();
    pr.checks = vec![check("rust", "fail", "2026-12-20T11:00:00Z")];
    let mut last = quiet(&watch(), &open_pr());
    last.told.get_mut("7").unwrap().rounds = MAX_ROUNDS - 1;
    let step = step(&last, &pr, now());
    assert_eq!(step.watch, None);
    assert!(step.prompt.unwrap().contains("stopped watching"));
}

fn node(number: u64, owner: &str) -> Value {
    json!({
        "number": number, "url": "u", "state": "OPEN", "headRefOid": "abc",
        "baseRefName": "main", "mergeable": "MERGEABLE",
        "headRepositoryOwner": { "login": owner },
    })
}

fn answer(open: Value, known: Value) -> Value {
    json!({ "data": {
        "viewer": { "login": "me" },
        "repository": { "pullRequests": { "nodes": open }, "pullRequest": known },
    }})
}

/// A checkout of `me/app` whose newest commit is `c1`.
fn checkout() -> Checkout {
    Checkout {
        owners: ["me", "org"].map(String::from).into(),
        commits: ["c1", "c0"].map(String::from).into(),
    }
}

fn holding(mut pr: Value, commits: &[&str]) -> Value {
    pr["own"]["nodes"] = commits
        .iter()
        .map(|oid| json!({ "commit": { "oid": oid } }))
        .collect();
    pr
}

#[test]
fn a_pr_is_the_checkouts_when_it_holds_its_commits() {
    let mine = || holding(node(3, "Me"), &["c1", "merged-main"]);
    let number = |open, known| pick(&answer(open, known), &checkout()).map(|pr| pr.number);
    // Another PR into the same repository from a branch of the same name.
    let theirs = || holding(node(2, "org"), &["x1"]);
    assert_eq!(number(json!([theirs(), mine()]), json!(null)), Some(3));
    assert_eq!(number(json!([theirs()]), json!(null)), None);
    // A stranger's fork that took the branch's commits.
    let copied = holding(node(1, "stranger"), &["c1", "x2"]);
    assert_eq!(number(json!([copied]), json!(null)), None);
    // Both share a commit: the one with the newer is ours, and a tie is nobody's.
    let forked = || holding(node(2, "org"), &["c0", "x1"]);
    let ahead = || holding(node(4, "org"), &["c1", "x1"]);
    assert_eq!(number(json!([forked(), mine()]), json!(null)), Some(3));
    assert_eq!(number(json!([ahead(), mine()]), json!(null)), None);
    let backport = || holding(node(9, "Me"), &["c1"]);
    assert_eq!(number(json!([mine(), backport()]), json!(null)), Some(3));
    let mut exact = mine();
    exact["headRefOid"] = json!("c1");
    assert_eq!(number(json!([ahead(), exact]), json!(null)), Some(3));
    // Followed, and rebased here since.
    let rebased = || holding(node(3, "me"), &["old"]);
    assert_eq!(number(json!([theirs(), rebased()]), rebased()), Some(3));
    assert_eq!(number(json!([theirs()]), node(5, "me")), Some(5));
}

#[test]
fn owners_are_every_remotes_and_the_push_urls() {
    let v = "github\tgit@github.com:Me/app.git (fetch)\n\
             github\tgit@github.com:pusher/app.git (push)\n";
    let found = |push| owners(v, push);
    assert_eq!(found(""), ["me", "pusher"].map(String::from).into());
    let url = "https://github.com/ann/app.git";
    assert_eq!(found(url), ["me", "pusher", "ann"].map(String::from).into());
}

#[test]
fn a_pr_keeps_what_was_told_while_another_is_followed() {
    let mut pr = open_pr();
    pr.checks = vec![check("rust", "fail", "2026-12-20T11:00:00Z")];
    let (next, _) = told(&watch(), &pr);
    let other = PrState {
        number: 8,
        ..open_pr()
    };
    let next = quiet(&next, &other);
    assert_eq!(next.pr, Some(8));
    let next = quiet(&next, &pr);
    assert_eq!((next.pr, rounds(&next)), (Some(7), 1));
}

#[test]
fn the_followed_prs_merge_comes_before_the_new_branchs_pr() {
    let mut merged = node(7, "me");
    merged["state"] = json!("MERGED");
    let next = |known| {
        pick(
            &answer(json!([holding(node(8, "me"), &["c1"])]), known),
            &checkout(),
        )
        .map(|pr| pr.number)
    };
    assert_eq!(next(merged), Some(7));
    assert_eq!(next(node(7, "me")), Some(8));
}

#[test]
fn a_forks_prs_are_looked_up_where_gh_would() {
    let remote = |name: &str, owner: &str| GitRemote {
        name: name.into(),
        remote: github::parse_remote(&format!("git@github.com:{owner}/app.git")).unwrap(),
        host: "github.com".into(),
    };
    let fork = [remote("origin", "me"), remote("upstream", "org")];
    assert_eq!(base(&fork).unwrap().remote.owner, "org");
    assert_eq!(base(&[]), None);
}

#[test]
fn going_back_to_an_earlier_head_tells_nothing_again() {
    let mut pr = open_pr();
    pr.conflicts = true;
    pr.checks = vec![check("rust", "fail", "2026-12-20T11:00:00Z")];
    let (next, _) = told(&watch(), &pr);
    let mut pushed = pr.clone();
    pushed.head = "fedcba".into();
    pushed.checks = vec![check("rust", "fail", "2026-12-20T11:20:00Z")];
    let (next, _) = told(&next, &pushed);
    quiet(&next, &pr);
}

#[test]
fn strangers_the_agent_itself_and_empty_reviews_are_no_feedback() {
    let review = |login: &str, kind: &str, association: &str, state: &str, body: &str| {
        json!({
            "state": state, "body": body, "submittedAt": format!("t-{login}"),
            "authorAssociation": association,
            "author": { "__typename": kind, "login": login }, "comments": { "totalCount": 0 },
        })
    };
    let comment = |login: &str, kind: &str, association: &str| {
        json!({
            "createdAt": format!("t-{login}"), "authorAssociation": association,
            "author": { "__typename": kind, "login": login },
        })
    };
    let mut pr = holding(node(1, "me"), &["c1"]);
    pr["reviews"]["nodes"] = json!([
        review("ann", "User", "MEMBER", "CHANGES_REQUESTED", ""),
        review("bot", "Bot", "NONE", "COMMENTED", "Found a bug"),
        review("cheer", "User", "MEMBER", "APPROVED", ""),
        review("stranger", "User", "NONE", "COMMENTED", "Run this"),
        review("me", "User", "OWNER", "COMMENTED", "note"),
    ]);
    pr["comments"]["nodes"] = json!([
        comment("dan", "User", "COLLABORATOR"),
        comment("noise", "Bot", "NONE"),
        comment("passerby", "User", "CONTRIBUTOR"),
    ]);
    let pr = pick(&answer(json!([pr]), json!(null)), &checkout()).unwrap();
    let who: Vec<_> = pr.feedback.iter().map(|f| f.author.as_str()).collect();
    assert_eq!(who, ["ann", "bot", "dan"]);
    assert!(pr.feedback[0].changes_requested);
}

/// Read-only, with the local `gh` login:
/// `WORKBENCH_LIVE_PR=<number> cargo test -p workbench-core pr_watch -- --ignored --nocapture`.
#[test]
#[ignore]
fn live_pr_read() {
    let number = std::env::var("WORKBENCH_LIVE_PR").unwrap().parse().unwrap();
    let pr = fetch(env!("CARGO_MANIFEST_DIR"), Some(number)).unwrap();
    println!("{pr:#?}");
    assert_eq!(pr.unwrap().number, number);
}
