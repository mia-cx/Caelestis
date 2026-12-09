//! Splits a fetch budget across tiles so changes wait as little as possible to be captured.
//!
//! A tile that changes at rate λ and is fetched at rate f leaves each change waiting
//! 1 / (2f) on average, so the expected wait over all changes is proportional to
//! Σ λᵢ / (2fᵢ). Minimising it under Σ fᵢ = R gives fᵢ = c·√λᵢ (Cho and Garcia-Molina,
//! *Effective page refresh policies for web crawlers*, 2003). Each rate is then clamped to
//! the cadence bounds and `c` is moved until the clamped rates spend the budget exactly:
//! water-filling, where the budget a clamp frees or takes flows to the unclamped tiles.

/// Fetch rates any one tile may get, in fetches per second.
#[derive(Clone, Copy, Debug)]
pub struct Bounds {
    /// Even a tile expected never to change gets this: one fetch per cadence ceiling.
    pub min: f64,
    /// No tile gets more: one fetch per cadence floor.
    pub max: f64,
}

/// Relative error in the spent budget at which the solver stops.
const TOLERANCE: f64 = 1e-12;
/// Solver steps before it settles. Newton on a piecewise linear function lands in a handful;
/// this only bounds pathological inputs, where bisection reaches `f64` precision well within it.
const MAX_STEPS: usize = 100;

/// Each tile's fetch rate, given `change_rates` (λᵢ, changes per second) and a `budget` (R,
/// fetches per second), minimising the expected wait of a change before it is captured.
///
/// A tile gets c·√λᵢ held to `bounds`, with `c` set so the rates sum to `budget`. When the
/// budget can't cover every tile's `bounds.min`, each gets `bounds.min`; when it exceeds what
/// the tiles can take, every tile that changes gets `bounds.max` and the rest is left
/// unspent, since fetching a tile expected never to change captures nothing. A non-finite or
/// negative change rate counts as zero.
///
/// O(n) per solver step, and the solver takes a handful of steps: about 100 ms for the
/// whole canvas in a release build.
pub fn allocate(change_rates: &[f64], budget: f64, bounds: Bounds) -> Vec<f64> {
    let roots: Vec<f64> = change_rates
        .iter()
        .map(|&rate| match rate.is_finite() && rate > 0.0 {
            true => rate.sqrt(),
            false => 0.0,
        })
        .collect();
    let rate_at = |c: f64, root: f64| (c * root).clamp(bounds.min, bounds.max);
    // Total rate at scale `c`, and its slope in `c`: nondecreasing and piecewise linear.
    let spend = |c: f64| {
        roots.iter().fold((0.0, 0.0), |(spent, slope), &root| match rate_at(c, root) {
            rate if rate == c * root => (spent + rate, slope + root),
            clamped => (spent + clamped, slope),
        })
    };

    // Every changing tile reaches `bounds.max` once c·√λ does for the slowest of them.
    let slowest = roots.iter().copied().filter(|&root| root > 0.0).reduce(f64::min);
    let c = match slowest {
        None => 0.0,
        Some(slowest) => solve(budget, 0.0, bounds.max / slowest, spend),
    };
    roots.iter().map(|&root| rate_at(c, root)).collect()
}

/// The `c` in `[low, high]` at which `spend(c)` reaches `budget`, or the nearer end when it
/// never does. `spend` returns the total and its slope, and is nondecreasing in `c`. Newton
/// steps inside a shrinking bracket, with bisection where Newton would leave it.
fn solve(budget: f64, mut low: f64, mut high: f64, spend: impl Fn(f64) -> (f64, f64)) -> f64 {
    if spend(low).0 >= budget {
        return low;
    }
    if spend(high).0 <= budget {
        return high;
    }
    let mut c = low + (high - low) / 2.0;
    for _ in 0..MAX_STEPS {
        let (spent, slope) = spend(c);
        if (spent - budget).abs() <= TOLERANCE * budget {
            break;
        }
        match spent < budget {
            true => low = c,
            false => high = c,
        }
        let newton = c + (budget - spent) / slope;
        c = match slope > 0.0 && newton > low && newton < high {
            true => newton,
            false => low + (high - low) / 2.0,
        };
    }
    c
}

#[cfg(test)]
mod tests {
    use super::*;

    const BOUNDS: Bounds = Bounds {
        min: 1.0 / 86_400.0,
        max: 1.0 / 5.0,
    };

    /// Mean wait of a change before capture, up to the constant ½: Σ λᵢ/fᵢ over Σ λᵢ.
    fn expected_wait(change_rates: &[f64], rates: &[f64]) -> f64 {
        let weighted: f64 = change_rates.iter().zip(rates).map(|(l, f)| l / f).sum();
        weighted / change_rates.iter().sum::<f64>()
    }

    fn assert_spends(rates: &[f64], budget: f64) {
        let spent: f64 = rates.iter().sum();
        assert!((spent - budget).abs() <= budget * 1e-9, "spent {spent}, budget {budget}");
    }

    /// Changes from once a week to once a minute, heavily skewed towards quiet tiles.
    fn skewed(n: usize) -> Vec<f64> {
        (0..n).map(|i| 1.0 / (60.0 * 10_080_f64.powf((i % 97) as f64 / 96.0))).collect()
    }

    #[test]
    fn unclamped_rates_follow_the_square_root_of_change_and_spend_the_budget() {
        let change_rates = [1.0 / 3600.0, 4.0 / 3600.0, 16.0 / 3600.0];
        let rates = allocate(&change_rates, 0.07, BOUNDS);

        assert_spends(&rates, 0.07);
        assert!((rates[1] / rates[0] - 2.0).abs() < 1e-9, "{rates:?}");
        assert!((rates[2] / rates[0] - 4.0).abs() < 1e-9, "{rates:?}");
    }

    /// A tile pinned at a bound gives up or takes budget, and the rest of the tiles share
    /// what is left in proportion to √λ.
    #[test]
    fn clamped_tiles_hand_their_budget_to_the_rest() {
        let change_rates = [1.0, 1.0 / 3600.0, 4.0 / 3600.0, 1e-12];
        let budget = 0.5;
        let rates = allocate(&change_rates, budget, BOUNDS);

        assert_spends(&rates, budget);
        assert_eq!(rates[0], BOUNDS.max, "the hot tile is held to the cadence floor");
        assert_eq!(rates[3], BOUNDS.min, "a near-silent tile still gets one fetch a day");
        assert!((rates[2] / rates[1] - 2.0).abs() < 1e-9, "{rates:?}");
    }

    #[test]
    fn beats_a_uniform_split_for_skewed_activity() {
        let change_rates = skewed(1000);
        let budget = 2.0;
        let rates = allocate(&change_rates, budget, BOUNDS);
        let uniform = vec![budget / 1000.0; 1000];

        assert_spends(&rates, budget);
        let (best, even) = (expected_wait(&change_rates, &rates), expected_wait(&change_rates, &uniform));
        assert!(best < 0.8 * even, "√λ {best:.0} s, uniform {even:.0} s");
    }

    /// No budget, or less than one fetch per cadence ceiling for each tile, still polls
    /// every tile that often.
    #[test]
    fn too_small_a_budget_leaves_every_tile_at_the_minimum() {
        for budget in [0.0, BOUNDS.min] {
            assert_eq!(allocate(&[0.0, 1.0 / 60.0, 1.0], budget, BOUNDS), [BOUNDS.min; 3]);
        }
    }

    /// More budget than every tile can take caps each at the cadence floor; a tile expected
    /// never to change is not fetched more for it.
    #[test]
    fn too_large_a_budget_caps_every_changing_tile() {
        let rates = allocate(&[1.0 / 3600.0, 1.0 / 86_400.0, 0.0], 100.0, BOUNDS);
        assert_eq!(rates, [BOUNDS.max, BOUNDS.max, BOUNDS.min]);
        assert!(allocate(&[], 100.0, BOUNDS).is_empty());
    }
}
