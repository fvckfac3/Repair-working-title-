# Content review guide

Repair's content is written as version-controlled YAML. **All material is an internal draft awaiting independent review**; `in_review` is a workflow status, not clinical approval. Review the source files in a pull request, or open the module folders on the working branch in GitHub. No real or sensitive personal information should be entered into the prototype.

## Where to start

1. Begin with the [safety questions](../content/global/safety-screen.yaml), [onboarding relationship check](../content/global/onboarding-health-check.yaml), [check-in prompts](../content/global/checkins.yaml), [weekly conversation](../content/global/weekly-state-of-us.yaml), and [resources](../content/global/resources.yaml).
2. Open a module folder below. `module.yaml` describes its scope and outline; `assessment.yaml`, `lessons/`, `exercises/`, `conversations/`, `journal.yaml`, and `ritual.yaml` contain the authored material. The actual YAML, not the historical outline, is authoritative.
3. Review the language and the way the app presents it. In a development build, complete the safety screen using **test information only**, then browse Library and open individual activities. If safety mode is active, normal relationship activities are intentionally restricted. Release builds intentionally do not expose the draft library.
4. Leave comments directly on the relevant lines in the draft pull request, or document findings against the file path and activity ID. Record the reviewer, their qualifications, date, content version, required changes, and eventual approval. Do not change a module to `published` merely because a draft exists.

## Module folders

### Stabilize

- [Calming the Storm](../content/modules/calming-the-storm/)
- [Communicating Without Wounding](../content/modules/communicating-without-wounding/)
- [Fighting Fair](../content/modules/fighting-fair/)

### Repair

- [Repairing Trust](../content/modules/repairing-trust/)
- [Healing After Infidelity](../content/modules/healing-after-infidelity/)
- [Forgiveness & Releasing Resentment](../content/modules/forgiveness-and-resentment/)

### Reconnect

- [Deepening Connection](../content/modules/deepening-connection/)
- [Exploring Intimacy](../content/modules/exploring-intimacy/)
- [Rebuilding Friendship & Fun](../content/modules/rebuilding-friendship/)
- [Shared Meaning & Future Vision](../content/modules/shared-meaning/)

### Navigate specific challenges

- [Money as a Team](../content/modules/money-as-a-team/)
- [Partners in Parenting & Household Load](../content/modules/partners-at-home/)
- [Family, In-Laws & Boundaries](../content/modules/family-and-boundaries/)
- [At a Crossroads](../content/modules/at-a-crossroads/)
- [Navigating Big Life Transitions](../content/modules/navigating-life-transitions/)
- [Addiction & Recovery in Relationships](../content/modules/addiction-and-recovery/)
- [Mental Health in the Relationship](../content/modules/mental-health-and-relationships/)
- [Rebuilding After Separation](../content/modules/rebuilding-after-separation/)

## What needs review

A qualified clinician should review each module's wording, original assessment questions and illustrative scoring, recommendations, accessibility, inclusiveness, and realistic player behavior. The app is educational; its assessments are not validated diagnoses, and scores cannot establish safety or predict outcomes.

A domestic-violence specialist should separately review safety screening and the entire experience for fear, coercive control, monitoring, retaliation, safe exits, and consent. Joint work is not a remedy for abuse. Every conversation or exercise must be optional and safely stoppable; a negative screen does not establish that someone is safe. Specialist review is especially important for infidelity, intimacy, addiction, mental health, separation, finances, parenting, and legal or medical matters.

After changes, run `pnpm content:build` to regenerate the bundled content, `pnpm content:check` to verify it is current, and `pnpm test` for automated regressions. These checks validate structure and selected behavior; they do not replace professional review. See [release readiness](release-readiness.md) for the complete blockers.
