import json
import pathlib

import pytest

from xrs.collectors.router_ssh import parse_station_dump

DUMP = """Station 02:00:00:00:00:01 (on ap-mld0)
\tauthorized:\tyes
\tinactive time:\t66130 ms
\trx bytes:\t104277724
\trx packets:\t424261
\ttx bytes:\t351012200
\ttx packets:\t365703
\ttx retries:\t3
\ttx failed:\t1
\trx drop misc:\t4
\tsignal:  \t-58 dBm
\tsignal avg:\t-56 dBm
\ttx bitrate:\t6.0 MBit/s
\trx bitrate:\t432.3 MBit/s 160MHz EHT-MCS 2 EHT-NSS 2 EHT-GI 0
\tlast ack signal:-55 dBm
\tavg ack signal:\t-55 dBm
\tconnected time:\t102266 seconds
Station 02:00:00:00:00:02 (on ap-mld0)
\tinactive time:\t210 ms
\tsignal:  \t-57 dBm
\tlast ack signal:-60 dBm
\tavg ack signal:\t-59 dBm
\ttx bitrate:\t432.3 MBit/s 160MHz EHT-MCS 2 EHT-NSS 2 EHT-GI 0
\trx bitrate:\t144.1 MBit/s 80MHz EHT-MCS 1 EHT-NSS 2 EHT-GI 0
\tconnected time:\t50 seconds
"""


def test_parse_station_dump_fields():
    rows = parse_station_dump(DUMP, ts=1000.0, source="live")
    assert len(rows) == 2
    a, b = rows
    assert a["station"] == "02:00:00:00:00:01"
    assert a["signal"] == -58 and a["signal_avg"] == -56
    assert a["ack"] == -55 and a["ack_avg"] == -55
    assert a["inactive_ms"] == 66130
    assert a["rx_kbps"] == 432.3 and a["tx_kbps"] == 6.0
    assert a["rx_bw"] == 160 and a["rx_nss"] == 2 and a["rx_mcs"] == 2
    assert a["tx_packets"] == 365703 and a["tx_retries"] == 3 and a["tx_failed"] == 1
    assert a["connected_s"] == 102266
    assert a["ts"] == 1000.0 and a["source"] == "live"
    assert b["station"] == "02:00:00:00:00:02"
    assert b["rx_kbps"] == 144.1 and b["rx_bw"] == 80 and b["rx_nss"] == 2
    assert b["ack"] == -60 and b["ack_avg"] == -59


def test_parse_empty_dump():
    assert parse_station_dump("", ts=1.0) == []


def test_fixture_live_40s_parses_station_batches():
    fixture = pathlib.Path(__file__).parent / "fixtures" / "live_quiet_40s.jsonl"
    rows = [json.loads(l) for l in fixture.read_text().splitlines() if l.strip()]
    assert len(rows) > 400
    stations = {r["station"] for r in rows}
    assert len(stations) == 2
    for r in rows:
        assert r["ack_avg"] is not None and -90 < r["ack_avg"] < -20
        assert r["source"] == "live"
