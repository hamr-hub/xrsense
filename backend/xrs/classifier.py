"""Distance-weighted kNN zone classifier with honest evaluation metrics."""
from __future__ import annotations

import time
from dataclasses import dataclass, field

import numpy as np

from .features import (
    FEATURE_DIM_PER_STATION,
    assemble_matrix,
    feature_layout,
)


def _encode(vec_by_station: dict[str, list[float]], stations: list[str]) -> np.ndarray:
    x = np.zeros(len(stations) * FEATURE_DIM_PER_STATION, dtype=np.float64)
    for j, st in enumerate(stations):
        f = vec_by_station.get(st)
        off = j * FEATURE_DIM_PER_STATION
        if f is None or len(f) != FEATURE_DIM_PER_STATION - 1:
            continue
        x[off:off + FEATURE_DIM_PER_STATION - 1] = np.asarray(f, dtype=np.float64)
        x[off + FEATURE_DIM_PER_STATION - 1] = 1.0
    return x


def _knn_predict(Xz: np.ndarray, y: list[str], xz: np.ndarray, k: int) -> tuple[str, float, dict]:
    d = np.linalg.norm(Xz - xz, axis=1)
    k = max(1, min(k, len(y)))
    idx = np.argsort(d)[:k]
    w: dict[str, float] = {}
    for i in idx:
        w[y[i]] = w.get(y[i], 0.0) + 1.0 / (float(d[i]) + 0.05)
    total = sum(w.values()) or 1.0
    probs = {c: v / total for c, v in w.items()}
    label = max(probs, key=probs.get)
    return label, float(probs[label]), probs


def _metrics(y_true: list[str], y_pred: list[str], classes: list[str]) -> dict:
    n = len(y_true)
    cm = {c: {c2: 0 for c2 in classes} for c in classes}
    for t, p in zip(y_true, y_pred):
        cm[t][p] = cm[t].get(p, 0) + 1
    per_class = {}
    for c in classes:
        tp = cm[c][c]
        fp = sum(cm[o][c] for o in classes if o != c)
        fn = sum(cm[c][o] for o in classes if o != c)
        prec = tp / (tp + fp) if tp + fp else 0.0
        rec = tp / (tp + fn) if tp + fn else 0.0
        f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
        per_class[c] = {"precision": round(prec, 3), "recall": round(rec, 3),
                        "f1": round(f1, 3), "support": tp + fn}
    acc = sum(1 for t, p in zip(y_true, y_pred) if t == p) / n if n else 0.0
    macro_f1 = sum(v["f1"] for v in per_class.values()) / len(classes) if classes else 0.0
    return {"accuracy": round(acc, 4), "macro_f1": round(macro_f1, 4),
            "confusion": cm, "per_class": per_class, "n_eval": n}


@dataclass
class ZoneModel:
    stations: list[str]
    classes: list[str]
    mean: list[float]
    scale: list[float]
    Xz: list[list[float]]
    y: list[str]
    k: int
    metrics: dict = field(default_factory=dict)
    created: float = field(default_factory=time.time)
    calibration_ids: list[int] = field(default_factory=list)
    feature_names: list[str] = field(default_factory=list)
    noise_scales: dict = field(default_factory=dict)

    # -- serialisation ------------------------------------------------------
    def to_dict(self) -> dict:
        return {
            "variant": "knn-v1",
            "stations": self.stations, "classes": self.classes,
            "mean": self.mean, "scale": self.scale,
            "Xz": self.Xz, "y": self.y, "k": self.k,
            "metrics": self.metrics, "created": self.created,
            "calibration_ids": self.calibration_ids,
            "feature_names": self.feature_names or feature_layout(self.stations),
            "noise_scales": self.noise_scales,
        }

    @classmethod
    def from_dict(cls, d: dict) -> "ZoneModel":
        return cls(
            stations=list(d["stations"]), classes=list(d["classes"]),
            mean=list(d["mean"]), scale=list(d["scale"]),
            Xz=[list(r) for r in d["Xz"]], y=list(d["y"]), k=int(d.get("k", 5)),
            metrics=d.get("metrics", {}), created=float(d.get("created", time.time())),
            calibration_ids=list(d.get("calibration_ids", [])),
            feature_names=list(d.get("feature_names", [])),
            noise_scales=dict(d.get("noise_scales") or {}),
        )

    # -- inference ----------------------------------------------------------
    def predict(self, vec_by_station: dict[str, list[float]]) -> dict:
        x = _encode(vec_by_station, self.stations)
        xz = (x - np.asarray(self.mean)) / np.asarray(self.scale)
        Xz = np.asarray(self.Xz, dtype=np.float64)
        label, conf, probs = _knn_predict(Xz, self.y, xz, self.k)
        ordered = sorted(probs.values(), reverse=True)
        margin = (ordered[0] - ordered[1]) if len(ordered) > 1 else ordered[0]
        return {"label": label, "confidence": round(conf, 4),
                "probs": {k: round(v, 4) for k, v in probs.items()},
                "margin": round(float(margin), 4),
                "stations_present": [s for s in self.stations if s in vec_by_station]}


def train_zone_model(rows: list[dict], k: int = 5,
                     noise_scales: dict[str, list[float]] | None = None) -> ZoneModel:
    """Train kNN from stored feature payload rows (each has vector/label/ts).

    ``noise_scales`` (per-station [ack, signal] motion normalisation) can be
    supplied by the caller when it was measured directly on the empty-baseline
    telemetry; otherwise it is approximated from the "empty" class features.
    """
    rows = [r for r in rows if r.get("vector") and r.get("label")]
    if not rows:
        raise ValueError("没有可用的校准特征窗口（先完成至少两个类别的校准采集）")
    stations = sorted({st for r in rows for st in r["vector"].keys()})
    if not stations:
        raise ValueError("校准时没有检测到任何 WiFi 站点，请确认采集源正在工作")
    classes = sorted({r["label"] for r in rows})
    if len(classes) < 2:
        raise ValueError("至少需要两个类别（例如 2 个区域，或 空白+1 个区域）才能训练定位模型")
    X, y, kept = assemble_matrix(rows, stations)
    mean = X.mean(axis=0)
    scale = X.std(axis=0)
    scale = np.where(scale < 1e-6, 1.0, scale)
    Xz = (X - mean) / scale
    n = len(y)
    kk = max(1, min(k, n))

    # ---- honest evaluation -------------------------------------------------
    eval_idx: list[int] = []
    eval_kind = "leave-one-out"
    train_for_eval: list[list[int]] = []
    if n >= 12 and all(y.count(c) >= 3 for c in classes):
        # per-class time-ordered holdout: every 3rd window is held out
        test_set: set[int] = set()
        by_class: dict[str, list[int]] = {}
        for i, lab in enumerate(y):
            by_class.setdefault(lab, []).append(i)
        for lab, ids in by_class.items():
            ids_sorted = sorted(ids, key=lambda i: kept[i].get("ts") or 0.0)
            for pos, i in enumerate(ids_sorted):
                if pos % 3 == 0 and len(ids_sorted) >= 3:
                    test_set.add(i)
        if test_set and len(test_set) < n:
            eval_kind = "time-block holdout (每 3 个窗口留 1)"
            y_true, y_pred = [], []
            train_ids = [i for i in range(n) if i not in test_set]
            for i in sorted(test_set):
                lab, _, _ = _knn_predict(Xz[train_ids], [y[j] for j in train_ids], Xz[i], k)
                y_true.append(y[i])
                y_pred.append(lab)
            eval_idx = sorted(test_set)
            metrics = _metrics(y_true, y_pred, classes)
    if not eval_idx:
        # leave-one-out
        y_true, y_pred = [], []
        for i in range(n):
            ids = [j for j in range(n) if j != i]
            if not ids:
                continue
            lab, _, _ = _knn_predict(Xz[ids], [y[j] for j in ids], Xz[i], k)
            y_true.append(y[i])
            y_pred.append(lab)
        metrics = _metrics(y_true, y_pred, classes)
        eval_kind = "leave-one-out"
    metrics["method"] = eval_kind if len(classes) and n >= 2 else "none"
    metrics["n_total"] = n
    metrics["n_classes"] = len(classes)
    metrics["class_counts"] = {c: y.count(c) for c in classes}
    metrics["window_s"] = None

    # noise scales for the motion estimator from the "empty" baseline
    ns: dict[str, list[float]] = {}
    for st, v in (noise_scales or {}).items():
        if st in stations:
            try:
                ns[st] = [max(1.0, round(float(v[0]), 3)), max(1.0, round(float(v[1]), 3))]
            except (TypeError, ValueError, IndexError):
                continue
    if not ns and "empty" in classes:
        for j, st in enumerate(stations):
            off = j * FEATURE_DIM_PER_STATION
            vals = []
            for i, r in enumerate(kept):
                if y[i] != "empty":
                    continue
                if X[i, off + FEATURE_DIM_PER_STATION - 1] < 0.5:
                    continue
                vals.append((X[i, off + 1], X[i, off + 3]))
            if vals:
                arr = np.asarray(vals)
                s_ack = max(1.0, float(2.2 * np.median(arr[:, 0])))
                s_sig = max(1.0, float(2.2 * np.median(arr[:, 1])))
                ns[st] = [round(s_ack, 3), round(s_sig, 3)]
    model = ZoneModel(
        stations=stations, classes=classes,
        mean=[float(v) for v in mean], scale=[float(v) for v in scale],
        Xz=[[float(v) for v in row] for row in Xz], y=list(y),
        k=kk, metrics=metrics,
        calibration_ids=sorted({int(r["calib_id"]) for r in kept if r.get("calib_id")}),
        noise_scales=ns,
    )
    return model
