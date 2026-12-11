package config

import "testing"

func TestDashboardApplyDefaults(t *testing.T) {
	var d Dashboard
	if !d.IsEnabled() {
		t.Fatal("a config that names nothing must count as enabled")
	}
	d.ApplyDefaults()
	if !d.IsEnabled() || d.IdleWindowHours != DefaultDashboardIdleWindowHours {
		t.Fatalf("defaults = enabled %v, window %d", d.IsEnabled(), d.IdleWindowHours)
	}

	off := false
	d = Dashboard{Enable: &off, IdleWindowHours: 6}
	d.ApplyDefaults()
	if d.IsEnabled() || d.IdleWindowHours != 6 {
		t.Fatalf("explicit values were overwritten: enabled %v, window %d", d.IsEnabled(), d.IdleWindowHours)
	}

	d = Dashboard{IdleWindowHours: -1}
	d.ApplyDefaults()
	if d.IdleWindowHours != DefaultDashboardIdleWindowHours {
		t.Fatalf("a negative window = %d, want the default", d.IdleWindowHours)
	}
}
