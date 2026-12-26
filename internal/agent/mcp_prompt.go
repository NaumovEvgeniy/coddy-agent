package agent

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"github.com/EvilFreelancer/coddy-agent/internal/config"
	"github.com/EvilFreelancer/coddy-agent/internal/llm"
	"github.com/EvilFreelancer/coddy-agent/internal/mcp"
	"github.com/EvilFreelancer/coddy-agent/internal/platform"
)

var (
	mcpSecretKey      = regexp.MustCompile(`(?i)password|passwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|cookie|credential|^auth$|^pwd$`)
	mcpSecretText     = regexp.MustCompile(`(?i)(\b(?:bearer|basic)\s+|(?:password|passwd|token|secret|api[_-]?key|signature)=)[^\s&#,;]+`)
	mcpURLCredentials = regexp.MustCompile(`(://[^/:@\s]*:)[^/@\s]+@`)
)

func maskMCPText(text string) string {
	text = mcpURLCredentials.ReplaceAllString(platform.SanitizeOutput(text), "${1}"+config.RedactedValue+"@")
	return mcpSecretText.ReplaceAllString(text, "${1}"+config.RedactedValue)
}

// Redact nested objects and arrays, including headers encoded as name/value pairs.
func maskMCPValue(value any) any {
	switch v := value.(type) {
	case map[string]any:
		name, _ := v["name"].(string)
		for key, child := range v {
			if mcpSecretKey.MatchString(key) || (strings.EqualFold(key, "value") && mcpSecretKey.MatchString(name)) {
				v[key] = config.RedactedValue
			} else {
				v[key] = maskMCPValue(child)
			}
		}
	case []any:
		for i, child := range v {
			v[i] = maskMCPValue(child)
		}
	case string:
		return maskMCPText(v)
	}
	return value
}

func mcpDisplayArgs(input string) (args, reason string) {
	if input == "" {
		return "{}", ""
	}
	value, ok := decodeToolArgs(input)
	if !ok {
		return "[invalid MCP arguments]", ""
	}
	masked := maskMCPValue(value)
	if obj, ok := masked.(map[string]any); ok {
		reason, _ = obj["permission_rationale"].(string)
	}
	var data bytes.Buffer
	enc := json.NewEncoder(&data)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(masked); err != nil {
		return "[invalid MCP arguments]", ""
	}
	return strings.TrimSuffix(data.String(), "\n"), reason
}

func visibleToolArgs(tc llm.ToolCall) string {
	if !isMCPToolName(tc.Name) {
		return tc.InputJSON
	}
	args, _ := mcpDisplayArgs(tc.InputJSON)
	return args
}

func (c *mcpCall) prompt(input, lang string) string {
	origin, _ := c.client.PermissionIdentity()
	ru := lang == "ru"
	scope := "ACP session"
	if ru {
		scope = "сессия ACP"
	}
	switch origin {
	case mcp.OriginHome:
		scope = "global"
		if ru {
			scope = "глобально"
		}
	case mcp.OriginProject:
		scope = "project: " + mcp.TrustWorkspace(c.cwd)
		if ru {
			scope = "проект: " + mcp.TrustWorkspace(c.cwd)
		}
	}
	args, reason := mcpDisplayArgs(input)
	var b strings.Builder
	fmt.Fprintf(&b, "MCP: %s (%s)\n%s", c.client.Name(), scope, c.tool)
	if c.description != "" {
		fmt.Fprintf(&b, "\n%s", maskMCPText(c.description))
	}
	purpose, arguments := "Purpose", "Arguments"
	if ru {
		purpose, arguments = "Цель", "Аргументы"
	}
	if reason != "" {
		fmt.Fprintf(&b, "\n\n%s: %s", purpose, reason)
	}
	fmt.Fprintf(&b, "\n\n%s:\n%s", arguments, args)
	return b.String()
}
