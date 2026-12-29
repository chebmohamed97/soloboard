package domain

import (
	"errors"
	"regexp"
	"slices"
)

// The same limit as frontend/src/domain/columns.ts.
const MaxColumns = 12

// Column is one column of a project's board. Its name is in the encrypted content
// of the project. The JSON names are those stored in the database.
type Column struct {
	ID string `json:"id"`
	// Color is a palette name, which each theme has its own shade for.
	Color string `json:"color"`
	// Done marks the column whose tasks are finished.
	Done bool `json:"done"`
}

// Columns are the columns of a project in board order.
type Columns []Column

var (
	columnID     = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	columnColors = []string{"gray", "orange", "purple", "green", "blue", "pink", "teal", "yellow"}
)

// Validate says what is wrong with the list.
func (cs Columns) Validate() error {
	if len(cs) == 0 {
		return errors.New("a board needs at least one column")
	}
	if len(cs) > MaxColumns {
		return errors.New("a board can have at most 12 columns")
	}
	ids, done := map[string]bool{}, 0
	for _, c := range cs {
		switch {
		// The app keeps ids as object keys, where __proto__ is not safe.
		case !columnID.MatchString(c.ID) || c.ID == "__proto__" || ids[c.ID]:
			return errors.New("column ids must be unique and 1 to 64 letters, digits, dashes or underscores")
		case !slices.Contains(columnColors, c.Color):
			return errors.New("unknown column color")
		}
		ids[c.ID] = true
		if c.Done {
			done++
		}
	}
	if done > 1 {
		return errors.New("only one column can be the done column")
	}
	if done == len(cs) {
		return errors.New("at least one column must be for open tasks")
	}
	return nil
}

func (cs Columns) Has(id string) bool {
	return slices.ContainsFunc(cs, func(c Column) bool { return c.ID == id })
}

// FirstOpen is where new and restored tasks go. Every valid list has one.
func (cs Columns) FirstOpen() string {
	for _, c := range cs {
		if !c.Done {
			return c.ID
		}
	}
	return ""
}
