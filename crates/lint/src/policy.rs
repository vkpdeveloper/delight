//! Rule levels and allow lists from the project policy.

use delight_protocol::{Enforcement, Policy, RuleConfig, RuleLevel, Severity};

/// Rule IDs this crate reports. Each is in `delight_protocol::RULES`.
pub mod rule {
    pub const NO_RESTYLE: &str = "no-restyle";
    pub const NO_RAW_COLORS: &str = "no-raw-colors";
    pub const NO_ARBITRARY_VALUES: &str = "no-arbitrary-values";
    pub const NO_INLINE_STYLES: &str = "no-inline-styles";
    pub const NO_UNKNOWN_CLASSES: &str = "no-unknown-classes";
    pub const REQUIRE_STATIC_CLASSES: &str = "require-static-classes";
    pub const DUPLICATE_CONTROL: &str = "duplicate-control";
    pub const DETACHED_VALUE: &str = "detached-value";
    pub const PREFER_LIBRARY_COMPONENT: &str = "prefer-library-component";
    pub const PROTOTYPE_BROKEN_LINK: &str = "prototype-broken-link";
    pub const PROTOTYPE_KEYBOARD_ACCESS: &str = "prototype-keyboard-access";
}

/// The level a rule has when the policy does not configure it.
pub fn default_level(rule_id: &str) -> RuleLevel {
    match rule_id {
        rule::NO_RESTYLE
        | rule::NO_RAW_COLORS
        | rule::NO_ARBITRARY_VALUES
        | rule::NO_INLINE_STYLES
        | rule::NO_UNKNOWN_CLASSES
        | rule::REQUIRE_STATIC_CLASSES
        | rule::PROTOTYPE_BROKEN_LINK
        | rule::PROTOTYPE_KEYBOARD_ACCESS => RuleLevel::Warning,
        rule::DUPLICATE_CONTROL | rule::DETACHED_VALUE | rule::PREFER_LIBRARY_COMPONENT => {
            RuleLevel::Suggestion
        }
        // `@shadcn/lint` rules and anything else.
        _ => RuleLevel::Warning,
    }
}

/// The project policy as lint reads it.
#[derive(Clone, Debug)]
pub struct RulePolicy {
    policy: Policy,
}

impl Default for RulePolicy {
    fn default() -> Self {
        Self::new(Policy {
            enforcement: Enforcement::Guided,
            rules: Vec::new(),
        })
    }
}

impl RulePolicy {
    pub fn new(policy: Policy) -> Self {
        Self { policy }
    }

    pub fn enforcement(&self) -> Enforcement {
        self.policy.enforcement
    }

    fn config(&self, rule_id: &str) -> Option<&RuleConfig> {
        self.policy
            .rules
            .iter()
            .find(|config| config.rule == rule_id)
    }

    /// The configured level, or the rule's default.
    pub fn level(&self, rule_id: &str) -> RuleLevel {
        self.config(rule_id)
            .map_or_else(|| default_level(rule_id), |config| config.level)
    }

    /// Whether the policy allows `class` (or a value) for this rule.
    pub fn allows(&self, rule_id: &str, class: &str) -> bool {
        self.config(rule_id)
            .is_some_and(|config| config.allow.iter().any(|allowed| allowed == class))
    }

    /// The severity of a finding, or `None` when the rule is off. Uncertain
    /// findings are never more than suggestions.
    pub fn severity(&self, rule_id: &str, uncertain: bool) -> Option<Severity> {
        let severity = match self.level(rule_id) {
            RuleLevel::Off => return None,
            RuleLevel::Suggestion => Severity::Suggestion,
            RuleLevel::Warning => Severity::Warning,
            RuleLevel::Blocking => Severity::Blocking,
        };
        Some(if uncertain {
            Severity::Suggestion
        } else {
            severity
        })
    }

    /// The severity of an external finding whose own level is `fallback`
    /// unless the policy configures its rule.
    pub fn severity_or(&self, rule_id: &str, fallback: Severity) -> Option<Severity> {
        match self.config(rule_id).map(|config| config.level) {
            None => Some(fallback),
            Some(RuleLevel::Off) => None,
            Some(RuleLevel::Suggestion) => Some(Severity::Suggestion),
            Some(RuleLevel::Warning) => Some(Severity::Warning),
            Some(RuleLevel::Blocking) => Some(Severity::Blocking),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_levels_and_allow_lists() {
        let policy = RulePolicy::new(Policy {
            enforcement: Enforcement::Strict,
            rules: vec![
                RuleConfig {
                    rule: String::from(rule::NO_RAW_COLORS),
                    level: RuleLevel::Blocking,
                    allow: Vec::new(),
                },
                RuleConfig {
                    rule: String::from(rule::NO_ARBITRARY_VALUES),
                    level: RuleLevel::Off,
                    allow: vec![String::from("w-[37px]")],
                },
            ],
        });
        assert_eq!(
            policy.severity(rule::NO_RAW_COLORS, false),
            Some(Severity::Blocking)
        );
        assert_eq!(
            policy.severity(rule::NO_RAW_COLORS, true),
            Some(Severity::Suggestion)
        );
        assert_eq!(policy.severity(rule::NO_ARBITRARY_VALUES, false), None);
        assert!(policy.allows(rule::NO_ARBITRARY_VALUES, "w-[37px]"));
        assert_eq!(
            policy.severity(rule::DETACHED_VALUE, false),
            Some(Severity::Suggestion)
        );
        assert_eq!(
            policy.severity_or("shadcn/button-variant", Severity::Warning),
            Some(Severity::Warning)
        );
        for id in [
            rule::NO_RESTYLE,
            rule::NO_RAW_COLORS,
            rule::NO_ARBITRARY_VALUES,
            rule::NO_INLINE_STYLES,
            rule::NO_UNKNOWN_CLASSES,
            rule::REQUIRE_STATIC_CLASSES,
            rule::DUPLICATE_CONTROL,
            rule::DETACHED_VALUE,
            rule::PREFER_LIBRARY_COMPONENT,
        ] {
            assert!(
                delight_protocol::RULES.contains(&id),
                "{id} is a known rule"
            );
        }
    }
}
