//! hcodex: the harness's own feature flags. Their keys are what users write in
//! `[features]`, and their defaults decide how a fresh install behaves, so both are pinned.

use crate::Feature;
use crate::Features;
use crate::Stage;
use crate::feature_for_key;
use crate::is_known_feature_key;
use pretty_assertions::assert_eq;
use std::collections::BTreeMap;

/// (key in config.toml, feature, on in a fresh install)
const HCODEX_FEATURES: &[(&str, Feature, bool)] = &[
    ("agent_role_provider", Feature::AgentRoleProvider, false),
    (
        "plugin_marketplace_auto_upgrade",
        Feature::PluginMarketplaceAutoUpgrade,
        true,
    ),
    ("thread_keeps_provider", Feature::ThreadKeepsProvider, false),
    (
        "hcodex_unfinished_turn_nudge",
        Feature::HcodexUnfinishedTurnNudge,
        true,
    ),
    ("hcodex_turn_meter", Feature::HcodexTurnMeter, false),
];

#[test]
fn harness_feature_keys_resolve_to_their_features() {
    for (key, feature, _) in HCODEX_FEATURES {
        assert_eq!(feature_for_key(key), Some(*feature), "{key}");
        assert_eq!(feature.key(), *key);
        assert!(is_known_feature_key(key), "{key}");
    }
}

#[test]
fn harness_features_have_the_documented_defaults() {
    let defaults = Features::with_defaults();
    for (key, feature, on_by_default) in HCODEX_FEATURES {
        assert_eq!(feature.default_enabled(), *on_by_default, "{key}");
        assert_eq!(defaults.enabled(*feature), *on_by_default, "{key}");
    }
}

#[test]
fn shipped_harness_features_are_stable_and_the_trial_is_marked_under_development() {
    for (key, feature, _) in HCODEX_FEATURES {
        // The turn meter is a trial: measured, no benefit shown, off by default. Turning it
        // on warns the user that it is under development. Everything else is shipped.
        let expected = if *feature == Feature::HcodexTurnMeter {
            Stage::UnderDevelopment
        } else {
            Stage::Stable
        };
        assert_eq!(feature.stage(), expected, "{key}");
        if expected == Stage::UnderDevelopment {
            assert!(
                !feature.default_enabled(),
                "{key} is a trial and must stay off"
            );
        }
    }
}

#[test]
fn a_features_table_can_turn_each_harness_feature_on_and_off() {
    for (key, feature, on_by_default) in HCODEX_FEATURES {
        let mut features = Features::with_defaults();
        features.apply_map(&BTreeMap::from([((*key).to_string(), !on_by_default)]));
        assert_eq!(features.enabled(*feature), !on_by_default, "{key} flipped");

        features.apply_map(&BTreeMap::from([((*key).to_string(), *on_by_default)]));
        assert_eq!(features.enabled(*feature), *on_by_default, "{key} restored");
    }
}

#[test]
fn every_harness_feature_appears_exactly_once_in_the_feature_table() {
    for (key, _, _) in HCODEX_FEATURES {
        let count = crate::FEATURES
            .iter()
            .filter(|spec| spec.key == *key)
            .count();
        assert_eq!(count, 1, "{key}");
    }
}

/// Upstream lists skills by name only by default; the harness does not. A skill's
/// description is what tells the model when to open it.
#[test]
fn skill_descriptions_stay_in_the_list_sent_to_the_model() {
    assert!(!Features::with_defaults().enabled(Feature::OmitSkillDescriptions));
    assert_eq!(
        feature_for_key("omit_skill_descriptions"),
        Some(Feature::OmitSkillDescriptions)
    );
}

/// Upstream starts a shared background server from OpenAI's standalone package. A hcodex
/// install has no such package, so with this on hcodex exits before its first screen.
#[test]
fn the_shared_background_server_is_opt_in() {
    let mut features = Features::with_defaults();
    assert!(!features.enabled(Feature::DaemonAutoStart));
    assert_eq!(
        feature_for_key("daemon_auto_start"),
        Some(Feature::DaemonAutoStart)
    );

    features.apply_map(&BTreeMap::from([("daemon_auto_start".to_string(), true)]));
    assert!(features.enabled(Feature::DaemonAutoStart));
}
