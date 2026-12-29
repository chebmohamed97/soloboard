package domain

import (
	"strings"
	"testing"
)

func TestPlaceInColumn(t *testing.T) {
	for _, c := range []struct {
		others, seen string
		want         int
	}{
		{"a b", "x a b", 0},
		{"a b", "a x b", 1},
		{"a b", "a b x", 2},
		{"", "x", 0},
		// Changed since it was seen.
		{"n b m", "a b x c", 2},
		{"n b m", "x b", 1},
		{"n b", "gone x", 2},
		{"n b", "", 2},
	} {
		if got := PlaceInColumn(strings.Fields(c.others), "x", strings.Fields(c.seen)); got != c.want {
			t.Errorf("others %q, seen %q: %d, want %d", c.others, c.seen, got, c.want)
		}
	}
}
