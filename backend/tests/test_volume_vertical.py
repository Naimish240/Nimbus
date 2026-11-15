import numpy as np

from volume.vertical import interp_to_heights, rh_from_mixing_ratio


def _column(z, v):
    return np.asarray(z, float)[:, None, None], np.asarray(v, float)[:, None, None]


def test_linear_profile_is_reproduced_exactly():
    z, v = _column([100, 600, 1500, 4000], [10, 5, -4, -29])  # v = 11 - z/100
    out = interp_to_heights({'v': v}, z, [100, 500, 1000, 3000, 4000], ground=np.array([[100.0]]))
    np.testing.assert_allclose(out['v'][:, 0, 0], [10, 6, 1, -19, -29], atol=1e-6)


def test_below_ground_and_above_top_are_missing():
    z, v = _column([300, 1000], [1, 2])
    out = interp_to_heights({'v': v}, z, [0, 250, 300, 1000, 1500], ground=np.array([[200.0]]))
    col = out['v'][:, 0, 0]
    assert np.isnan(col[0])          # below ground
    assert col[1] == 1               # between ground and lowest level: filled
    assert col[2] == 1 and col[3] == 2
    assert np.isnan(col[4])          # above the top level


def test_no_fill_below_lowest():
    z, v = _column([300, 1000], [1, 2])
    out = interp_to_heights({'v': v}, z, [250], ground=np.array([[200.0]]), fill_below_lowest=False)
    assert np.isnan(out['v'][0, 0, 0])


def test_ignored_and_unsorted_levels():
    # A NaN height (dropped below-ground pressure level) and levels out of order.
    z, v = _column([2000, np.nan, 0, 1000], [20, 999, 0, 10])
    out = interp_to_heights({'v': v}, z, [0, 500, 1500, 2000], ground=np.array([[0.0]]))
    np.testing.assert_allclose(out['v'][:, 0, 0], [0, 5, 15, 20])


def test_columns_are_independent():
    z = np.stack([np.full((1, 2), 0.0), np.array([[1000.0, 2000.0]])])
    v = np.stack([np.zeros((1, 2)), np.array([[10.0, 10.0]])])
    out = interp_to_heights({'v': v}, z, [500], ground=np.zeros((1, 2)))
    np.testing.assert_allclose(out['v'][0, 0], [5.0, 2.5])


def test_rh_saturated_and_dry():
    t = np.array([20.0])
    p = np.array([1000.0])
    es = 6.112 * np.exp(17.67 * 20 / (20 + 243.5))
    ws = 0.622 * es / (1000 - es)
    np.testing.assert_allclose(rh_from_mixing_ratio(np.array([ws]), p, t), [100.0])
    np.testing.assert_allclose(rh_from_mixing_ratio(np.array([ws / 2]), p, t), [50.0])
    assert rh_from_mixing_ratio(np.array([0.0]), p, t)[0] == 0.0
