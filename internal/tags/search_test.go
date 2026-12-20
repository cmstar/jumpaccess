package tags

import (
	"slices"
	"testing"
)

func TestParseSearch(t *testing.T) {
	for _, tc := range []struct {
		query      string
		want       []string
		incomplete bool
	}{
		{`  生产   Web  "Order  API"   "" `, []string{"生产", "Web", "Order  API"}, false},
		{`"订单 ""蓝组"""`, []string{`订单 "蓝组"`}, false},
		{`""""`, []string{`"`}, false},
		{`web "a b`, []string{"web", "a b"}, true},
		{`"`, nil, true},
		{`""`, nil, false},
		{`web"test`, []string{`web"test`}, false},
	} {
		got, pending := ParseSearch(tc.query)
		if !slices.Equal(got, tc.want) || pending != tc.incomplete {
			t.Errorf("%s 得到 %q, %v", tc.query, got, pending)
		}
	}
}
