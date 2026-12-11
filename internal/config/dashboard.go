package config

// DefaultDashboardIdleWindowHours is the idle window a config that names none gets.
const DefaultDashboardIdleWindowHours = 24

// Dashboard is the YAML dashboard section (key dashboard): the session
// dashboard of the web UI.
type Dashboard struct {
	// Enable shows the Dashboard screen in the web UI. Nil means on, as a
	// fresh install has it; the HTTP endpoint answers either way.
	Enable *bool `yaml:"enable"`
	// IdleWindowHours is how long a finished session stays in the done column.
	// Zero or negative means the default of 24 hours.
	IdleWindowHours int `yaml:"idle_window_hours"`
}

// ApplyDefaults fills the fields the operator left unset.
func (d *Dashboard) ApplyDefaults() {
	if d.Enable == nil {
		on := true
		d.Enable = &on
	}
	if d.IdleWindowHours <= 0 {
		d.IdleWindowHours = DefaultDashboardIdleWindowHours
	}
}

// IsEnabled reports whether the web UI shows the dashboard. A config built
// without ApplyDefaults counts as enabled.
func (d Dashboard) IsEnabled() bool {
	return d.Enable == nil || *d.Enable
}
