# Local arms are measurable only if every child runs on the arm's exact selector.
# Input: pi/model-routing.json, and $level, the arm's thinking level
# (jq --arg level max). True when at least one rule can apply to a local parent
# (parentClass "local" or unconstrained) and every such rule gives children
# either the parent itself, or the model its provider serves now (a served
# target, on a rule scoped to that provider's parents) at the arm's thinking
# level: no pinned thinkingLevel, or one equal to $level. So a route pinned at max
# keeps a :max arm's selector and moves an :xhigh arm's children.
#
# Shared by scripts/verify-harness.sh (gates every attended local arm) and
# tests/loom-model-ab-contract.sh (which also feeds it mutated policies).
. as $policy
| def keeps_selector:
    .use == {"kind": "parent"} or
    (.use.kind == "named" and
      (.when.parentModel as $parents
        | $policy.targets[.use.target]
        | type == "object" and (.served | type == "string")
          and $parents == (.served + "/*")
          and (.thinkingLevel == null or .thinkingLevel == $level)));
  [$policy.rules[] | select(.when.parentClass == "local" or .when.parentClass == null)] as $local
| ($local | length > 0) and all($local[]; keeps_selector)
