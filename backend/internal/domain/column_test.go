package domain

import (
	"fmt"
	"strings"
	"testing"
)

func TestValidateColumns(t *testing.T) {
	open := Column{ID: "a", Color: "gray"}
	done := Column{ID: "z", Color: "green", Done: true}
	with := func(change func(*Column)) Columns {
		c := Column{ID: "b", Color: "blue"}
		change(&c)
		return Columns{open, c}
	}
	many := func(n int) (out Columns) {
		for i := range n {
			out = append(out, Column{ID: fmt.Sprint(i), Color: "teal"})
		}
		return out
	}
	for name, columns := range map[string]Columns{
		"one": {open}, "done first": {done, open}, "most": many(MaxColumns),
	} {
		if err := columns.Validate(); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	for name, columns := range map[string]Columns{
		"none": {}, "too many": many(MaxColumns + 1), "only done": {done},
		"two done":   {open, done, {ID: "y", Color: "pink", Done: true}},
		"no id":      with(func(c *Column) { c.ID = "" }),
		"unsafe id":  with(func(c *Column) { c.ID = "__proto__" }),
		"invalid id": with(func(c *Column) { c.ID = "a b" }),
		"long id":    with(func(c *Column) { c.ID = strings.Repeat("a", 65) }),
		"same id":    with(func(c *Column) { c.ID = "a" }),
		"color":      with(func(c *Column) { c.Color = "#ffffff" }),
	} {
		if err := columns.Validate(); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if first := (Columns{done, open}).FirstOpen(); first != "a" {
		t.Errorf("first open: %q", first)
	}
}
