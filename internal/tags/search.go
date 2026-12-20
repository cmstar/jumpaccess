package tags

import (
	"strings"
	"unicode"
)

// ParseSearch 只在词首识别短语。末尾未闭合时仍返回预览词，供边输入边检索。
func ParseSearch(text string) (terms []string, incomplete bool) {
	chars := []rune(text)
	for pos := 0; pos < len(chars); {
		if unicode.IsSpace(chars[pos]) {
			pos++
			continue
		}
		start := pos
		if chars[pos] == '"' {
			pos++
			var phrase strings.Builder
			closed := false
			for pos < len(chars) {
				ch := chars[pos]
				pos++
				if ch == '"' {
					if pos == len(chars) || chars[pos] != '"' {
						closed = true
						break
					}
					pos++
				}
				phrase.WriteRune(ch)
			}
			if pos == len(chars) || unicode.IsSpace(chars[pos]) {
				if phrase.Len() > 0 {
					terms = append(terms, phrase.String())
				}
				incomplete = !closed
				continue
			}
			pos = start
		}
		for pos < len(chars) && !unicode.IsSpace(chars[pos]) {
			pos++
		}
		terms = append(terms, string(chars[start:pos]))
	}
	return terms, incomplete
}

// SearchFields 只将标记的名称作为关键词。旧值即使已不符合当前规则也可检索。
func (c Catalog) SearchFields(id string) []string {
	records := c.Records[strings.ToLower(id)]
	if len(records) == 0 {
		return nil
	}
	var fields []string
	for _, d := range c.Definitions {
		values, ok := records[d.ID]
		if !ok {
			continue
		}
		if d.Type == "flag" {
			fields = append(fields, d.Name)
		}
		for _, value := range values {
			fields = append(fields, value)
			if d.Type == "boolean" {
				switch value {
				case "true":
					fields = append(fields, "是")
				case "false":
					fields = append(fields, "否")
				}
			}
		}
	}
	return fields
}
