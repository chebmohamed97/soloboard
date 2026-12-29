package domain

import "slices"

// PlaceInColumn returns the index at which a task joins the others of a column.
// seen is the column as it should look, in the order the person saw it. The
// column may have changed since, so the task goes next to the neighbours that
// are still there.
func PlaceInColumn(others []string, id string, seen []string) int {
	at := slices.Index(seen, id)
	for i := at - 1; i >= 0; i-- {
		if index := slices.Index(others, seen[i]); index >= 0 {
			return index + 1
		}
	}
	for _, other := range seen[at+1:] {
		if index := slices.Index(others, other); index >= 0 {
			return index
		}
	}
	return len(others)
}
